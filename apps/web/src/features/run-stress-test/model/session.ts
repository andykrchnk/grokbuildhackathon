import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { StressReport, StressTest } from '@repo/types';
import { savedId, useAssembly } from '@/entities/assembly';
import { openStressTest, removeStressTest, runStressTest, sameCalculation, StressInputError, stressKey, suggestStressTest, useStress, useStressTests } from '@/entities/stress';
import { registerPrivateReset } from '@/shared/lib/private-state';

import { createStressMemory } from './memory.ts';
import { freeName, missingFrom, newestTest, sameRules, setupOf, tellingTest, withReport } from './tests.ts';

/** Why nothing can be tested right now: no model yet, one that is not saved yet, or an earlier version on screen. */
export type StressBlock = 'empty' | 'drawing' | 'older';

export interface StressProblem {
    message: string;
    retry?: () => void;
}

/** A name or a limit is saved once the person rests this long, in milliseconds. */
const REST = 600;

const none: StressReport[] = [];

const memory = createStressMemory();

registerPrivateReset(() => {

    memory.clear();
    useStress.getState().show(null);
});

/** What went wrong, with what to do about it. */
function say(error: unknown) {

    if (error instanceof StressInputError) return error.message;

    if (error instanceof DOMException && error.name === 'TimeoutError') return 'This took too long. Try again, or test a simpler part.';

    if (error instanceof TypeError) return 'Could not reach the server. Check the connection and try again.';

    // What does not match the expected shape comes as a list of schema issues.
    return error instanceof Error && error.name !== 'ZodError' ? error.message : 'The answer could not be read. Reload the page and try again.';
}

export type StressSession = ReturnType<typeof useStressTest>;

/**
 * Everything the stress panel does: which part and test are on screen, running, saving and
 * deleting. `finished` counts the tests the agent has finished, so that they show up here.
 * Mount it once, while the panel is open.
 */
export function useStressTest({ experimentId, finished }: { experimentId: string | undefined; finished: number }) {

    const client = useQueryClient();

    const model = useAssembly((state) => state.model);

    const latest = useAssembly((state) => state.latest);

    const selected = useAssembly((state) => state.selected);

    const modelId = savedId(latest) ?? '';

    // A new material can keep the iteration and still change every answer.
    const version = [modelId, latest?.revision, finished].join(':');

    // Before the first version is saved there is nothing to ask for.
    const saved = useStressTests(modelId ? experimentId : undefined, version);

    const tests = saved.data ?? none;

    const { draft, run, isRunning } = useStress();

    /** The part on its way to the screen, while there is no setup for it yet. */
    const [target, setTarget] = useState<string | null>(null);

    const [problem, setProblem] = useState<StressProblem | null>(null);

    const [isSuggesting, setIsSuggesting] = useState(false);

    const [isOpening, setIsOpening] = useState(false);

    const [startedAt, setStartedAt] = useState(0);

    /** Counts the tries to load the same picture. */
    const [attempt, setAttempt] = useState(0);

    // An attempt of the agent has no revision until the server has decided to keep it.
    const isDrawing = !savedId(model) || !latest?.revision;

    const block: StressBlock | undefined = !experimentId || !model?.parts.length ? 'empty' : isDrawing ? 'drawing' : savedId(model) !== modelId ? 'older' : undefined;

    // Answers arrive seconds after the question and need what is true by then.
    const now = useRef({ experimentId, version, tests });

    useLayoutEffect(() => {

        now.current = { experimentId, version, tests };
    });

    /** The suggestion or run on its way. Everything else that comes on screen stops it. */
    const job = useRef<AbortController | null>(null);

    /** The last setup from the app, to tell it from one that a person has changed. */
    const suggested = useRef<StressTest | null>(null);

    /** The last selected part that was dealt with. */
    const handled = useRef<string | null>(null);

    /** The part on screen is the selected one, so that a click on any other part is a change. */
    const aim = (partId: string) => {

        handled.current = partId;
        setTarget(partId);

        if (useAssembly.getState().selected !== partId) useAssembly.getState().select(partId);
    };

    /** A setup whose name or limits are not saved yet. */
    const unsaved = useRef<StressTest | null>(null);

    /** Saves go out one after the other, so an old one can never win over a new one. */
    const saving = useRef<Promise<void>>(Promise.resolve());

    const begin = () => {

        job.current?.abort();
        job.current = new AbortController();

        return job.current.signal;
    };

    const keepReport = useCallback(
        (report: StressReport, asked: string) => {

            const { experimentId = '', version } = now.current;

            const queryKey = stressKey(experimentId, version);

            // The list may not be here, or the model has changed since the test was sent. Then only the server knows which answers still fit.
            if (asked === version && client.getQueryData(queryKey)) client.setQueryData<StressReport[]>(queryKey, (list) => withReport(list ?? none, report));
            else void client.invalidateQueries({ queryKey });
        },
        [client],
    );

    /** Saves a name or a limit. The calculation is the same, so the picture on screen stays as it is. */
    const save = useCallback(
        (test: StressTest) => {

            const { experimentId, version } = now.current;

            if (!experimentId) return;

            saving.current = saving.current.then(async () => {

                try {

                    const answer = await runStressTest(experimentId, test);

                    memory.keepPicture(experimentId, answer);

                    const { draft, run } = useStress.getState();

                    if (draft?.id === test.id && run && sameCalculation(run.report, answer.report)) useStress.setState({ run: { ...run, report: answer.report } });

                    if (now.current.experimentId === experimentId) keepReport(answer.report, version);
                } catch (error) {

                    if (useStress.getState().draft?.id !== test.id) return;

                    setProblem({
                        message: say(error),
                        retry: () => {

                            setProblem(null);
                            save(useStress.getState().draft ?? test);
                        },
                    });
                }
            });
        },
        [keepReport],
    );

    const flush = useCallback(() => {

        const test = unsaved.current;

        unsaved.current = null;

        if (test) save(test);
    }, [save]);

    /** Tidies up before something else comes on screen: stops what is on its way and keeps what was changed. */
    const leave = useCallback(() => {

        job.current?.abort();
        flush();
        setProblem(null);
        setIsSuggesting(false);

        const { draft } = useStress.getState();

        const { experimentId, tests } = now.current;

        if (!draft || !experimentId) return;

        const report = tests.find(({ id }) => id === draft.id);

        // What only was looked at is no change. Kept as one, it would hide a newer test of the agent.
        // A new limit saves itself, but not while the answer is outdated: it waits for the next run.
        const isChanged = report ? !sameCalculation(draft, report) || (report.stale && !sameRules(draft, report)) : draft !== suggested.current;

        if (isChanged) memory.keepDraft(experimentId, draft);
        else memory.dropDraft(experimentId, draft.id);

        if (report || isChanged) memory.keepSeen(experimentId, draft.partId, { id: draft.id, newest: newestTest(tests, draft.partId)?.testedAt });
    }, [flush]);

    const suggest = async (partId: string) => {

        if (!experimentId) return;

        const signal = begin();

        setTarget(partId);
        setProblem(null);
        setIsSuggesting(true);
        useStress.getState().show(null);

        try {

            const { needsGrade: _, ...setup } = await suggestStressTest(experimentId, partId, signal);

            if (signal.aborted) return;

            const taken = [...now.current.tests.filter((test) => test.partId === partId), ...memory.draftsOf(experimentId, partId)].map(({ name }) => name);

            suggested.current = { ...setup, id: 'test-' + crypto.randomUUID().slice(0, 8), name: freeName(setup.name, taken) };
            useStress.getState().show(suggested.current);
            setIsSuggesting(false);
        } catch (error) {

            if (signal.aborted) return;
            setIsSuggesting(false);
            setProblem({ message: say(error), retry: () => void suggest(partId) });
        }
    };

    /** Shows a saved test: its numbers at once, its colours as soon as they are here. */
    const openTest = (report: StressReport) => {

        leave();
        aim(report.partId);

        const kept = experimentId && memory.draft(experimentId, report.id);

        useStress.getState().show(kept || setupOf(report), experimentId ? memory.picture(experimentId, report) : null);
    };

    /** Shows a setup that never ran. */
    const openDraft = (draft: StressTest) => {

        leave();
        aim(draft.partId);
        useStress.getState().show(draft);
    };

    const pickTest = (id: string) => {

        const report = tests.find((test) => test.id === id);

        const kept = experimentId && memory.draft(experimentId, id);

        if (report) openTest(report);
        else if (kept) openDraft(kept);
    };

    const openPart = (partId: string) => {

        leave();
        aim(partId);

        const newest = newestTest(tests, partId);

        const waiting = experimentId ? memory.draftsOf(experimentId, partId) : [];

        const last = experimentId ? memory.seen(experimentId, partId) : undefined;

        // Back to where the person was, unless something newer has come and nothing would be lost.
        if (last && (waiting.some(({ id }) => id === last.id) || (last.newest === newest?.testedAt && tests.some(({ id }) => id === last.id)))) pickTest(last.id);
        else if (newest) openTest(newest);
        else if (waiting.length) openDraft(waiting.at(-1)!);
        else void suggest(partId);
    };

    // Clicking a part, in the model or in a list, puts it on screen. Without one the newest test shows.
    const isSettled = saved.isSuccess;

    const started = useRef(false);

    useEffect(() => {

        if (block || !isSettled) return;

        const { draft, placing } = useStress.getState();

        const isNew = selected !== handled.current;

        handled.current = selected;

        // Somebody has put a test on screen before the panel opened, such as a card in the conversation.
        if (!started.current && draft) {

            started.current = true;
            aim(draft.partId);

            return;
        }

        started.current = true;

        if (selected && isNew) {

            // While a click is awaited it places a mark; it does not change the part.
            if (!placing && selected !== draft?.partId) openPart(selected);

            return;
        }

        if (draft || target) return;

        const newest = newestTest(tests);

        if (newest) openTest(newest);
        // Everything it calls works with what is on screen at that moment, so that is left out here.
    }, [block, isSettled, selected, target, tests]);

    // A new model can miss the part, or need another suggestion.
    const shownModel = useRef(modelId);

    useEffect(() => {

        if (shownModel.current === modelId || block) return;
        shownModel.current = modelId;

        const { draft, run, isRunning } = useStress.getState();

        const partId = draft?.partId ?? target;

        if (!partId) return;

        if (!model?.parts.some(({ id }) => id === partId)) {

            job.current?.abort();
            useStress.getState().show(null);
            setTarget(null);
            setIsSuggesting(false);
        } else if (!run && !isRunning && draft === suggested.current) void suggest(partId);
    });

    // An earlier version or a sketch is on screen, where the colours would not fit.
    useEffect(() => {

        if (!block) return;
        leave();
        useStress.getState().show(null);
        started.current = false;
        handled.current = null;
        setTarget(null);
    }, [block, leave]);

    const listed = draft ? tests.find(({ id }) => id === draft.id) : undefined;

    const answer = draft && run?.report.id === draft.id ? run.report : listed;

    const isOutdated = Boolean(draft && answer && (answer.stale || !sameCalculation(draft, answer)));

    // The numbers of a saved test come with the list. Its picture is fetched when it is looked at.
    const wantsPicture = Boolean(draft && !run && !isRunning && !block && listed && !listed.stale);

    const listedId = listed?.id;

    useEffect(() => {

        if (!wantsPicture || !experimentId || !listedId) return;

        const controller = new AbortController();

        const { signal } = controller;

        setIsOpening(true);

        void openStressTest(experimentId, listedId, signal)
            .then((answer) => {

                if (signal.aborted) return;
                memory.keepPicture(experimentId, answer);

                if (useStress.getState().draft?.id === answer.report.id) useStress.setState({ run: answer });
            })
            .catch((error: unknown) => {

                if (signal.aborted) return;

                setProblem({
                    message: say(error),
                    retry: () => {

                        setProblem(null);
                        setAttempt((count) => count + 1);
                    },
                });
            })
            .finally(() => {

                if (!signal.aborted) setIsOpening(false);
            });

        return () => {

            controller.abort();
            setIsOpening(false);
        };
    }, [attempt, experimentId, listedId, listed?.testedAt, wantsPicture]);

    /** What the list said about this test before. */
    const listedBefore = useRef(listed);

    // The list knows first when the part has changed or the agent has run the test again.
    useEffect(() => {

        const { draft, run, show } = useStress.getState();

        const known = [run?.report, listedBefore.current].find((report) => report?.id === listed?.id);

        listedBefore.current = listed;

        if (!listed || !draft || !known) return;

        if (listed.testedAt > known.testedAt) {

            // What the person has changed since stays on screen.
            if (sameCalculation(draft, known) && sameRules(draft, known)) show(setupOf(listed), experimentId ? memory.picture(experimentId, listed) : null);
        } else if (run && run.report === known && listed.stale !== known.stale) useStress.setState({ run: { ...run, report: { ...known, stale: listed.stale } } });
    }, [experimentId, listed]);

    const hasNewRules = Boolean(draft && answer && !isOutdated && !isRunning && !sameRules(draft, answer));

    useEffect(() => {

        unsaved.current = hasNewRules ? draft : null;

        if (!hasNewRules) return;

        const timer = window.setTimeout(flush, REST);

        return () => window.clearTimeout(timer);
    }, [draft, flush, hasNewRules]);

    const start = async () => {

        const { draft } = useStress.getState();

        if (!draft || !experimentId) return;

        const signal = begin();

        unsaved.current = null;
        setProblem(null);
        setStartedAt(Date.now());
        useStress.setState({ isRunning: true, placing: null, isSwinging: false });

        try {

            await saving.current;

            const answer = await runStressTest(experimentId, draft, signal);

            if (signal.aborted) return;
            memory.keepPicture(experimentId, answer);

            if (useStress.getState().draft?.id === draft.id) useStress.setState({ run: answer, times: 1, isRunning: false });
            keepReport(answer.report, version);
        } catch (error) {

            if (signal.aborted) return;
            useStress.setState({ isRunning: false });
            setProblem({ message: say(error), retry: () => void start() });
        }
    };

    const cancel = () => {

        job.current?.abort();
        useStress.setState({ isRunning: false });
    };

    const remove = async (test: StressTest) => {

        if (!experimentId) return;

        try {

            await saving.current;
            await removeStressTest(experimentId, test.id);
        } catch (error) {

            setProblem({ message: say(error), retry: () => void remove(test) });

            return;
        }

        memory.forget(experimentId, test.id);

        const { version, tests } = now.current;

        const rest = tests.filter(({ id }) => id !== test.id);

        client.setQueryData<StressReport[]>(stressKey(experimentId, version), rest);

        if (useStress.getState().draft?.id !== test.id) return;

        // What was changed about a deleted test goes with it.
        unsaved.current = null;
        useStress.getState().show(null);

        const newest = newestTest(rest, test.partId);

        if (newest) openTest(newest);
        else void suggest(test.partId);
    };

    /** Back to the setup that the answer belongs to. */
    const undo = () => {

        if (!answer || !experimentId) return;
        memory.dropDraft(experimentId, answer.id);
        useStress.getState().show(setupOf(answer), run?.report.id === answer.id ? run : memory.picture(experimentId, answer));
    };

    const create = () => {

        const partId = draft?.partId ?? target;

        if (!partId) return;
        leave();
        void suggest(partId);
    };

    // The panel is gone: nothing goes on behind it, and the next time starts from what is selected then.
    useEffect(
        () => () => {

            leave();

            // React mounts everything twice in development. The suggestion was stopped just now, so it has to be asked for again.
            started.current = false;
            handled.current = null;

            if (!useStress.getState().isOpen) useStress.getState().show(null);
        },
        [leave],
    );

    const parts = model?.assembly.groups.flatMap(({ components }) => components.map(({ id, name }) => ({ id: id as string, name }))) ?? [];

    const partId = draft?.partId ?? target;

    const part = model && !('sketch' in model) ? model.parts.find(({ id }) => id === partId) : undefined;

    return {
        block,
        parts,
        /** The part on screen or on its way there, as the model has it. */
        part,
        /** The test of every part that says the most about it: one that failed, or the newest. */
        tellingOf: (id: string) => tellingTest(tests, id),
        /** Saved tests of this part, oldest first. */
        tests: tests.filter((test) => test.partId === partId),
        /** Setups of this part that never ran and are not on screen. */
        waiting: experimentId && partId ? memory.draftsOf(experimentId, partId).filter(({ id }) => id !== draft?.id && !tests.some((test) => test.id === id)) : [],
        draft,
        /** The last answer to this test, whether or not it still fits the setup. */
        answer,
        isOutdated,
        isSaved: Boolean(listed),
        /** The next step before the test can run. */
        missing: draft && part ? missingFrom(draft, part.material.name) : undefined,
        isLoading: !block && !problem && (saved.isPending || isSuggesting || Boolean(target && !draft)),
        /** The numbers are here, the colours are still on their way. */
        isOpening,
        isRunning,
        startedAt,
        problem,
        /** The saved tests could not be loaded, so nobody knows what there is and what still fits. */
        listProblem: saved.isError ? { retry: () => void saved.refetch() } : undefined,
        dismiss: () => setProblem(null),
        start: () => void start(),
        cancel,
        pickPart: openPart,
        pickTest,
        undo: draft && answer && !sameCalculation(draft, answer) ? undo : undefined,
        create,
        remove: (test: StressTest) => remove(test),
        showLatest: () => useAssembly.getState().display(latest),
    };
}
