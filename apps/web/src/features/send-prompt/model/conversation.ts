import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { create } from 'zustand';

import type { ChatMessage, DesignPreview, DesignRecord } from '@repo/types';
import { loadCourse, playback, revisionPreview, history as loadIterations } from '@/entities/simulation';
import { renderReview, useAssembly } from '@/entities/assembly';
import { useRefreshDesign } from '@/entities/workspace';

import { ChatError, cancel, submitScreenshot, loadDraft, loadHistory, loadPreview, sendMessage, watchEvents } from '../api/agent.ts';

import { liveTail, mergeTurns, toTurn, toTurns } from './messages.ts';
import { createRun, receive, replyText, replyTools, startSession, type RunState } from './reconcile.ts';
import { sketchQueue } from './sketches.ts';
import { advanceProgress, type RunProgress } from './progress.ts';
import { resultForIteration, noteEngineering, openDesignResult as focusResult, type DesignResult } from './results.ts';

import type { ChatTurn } from './turns.ts';

export type { ChatTurn, ToolStep } from './turns.ts';
export type { DesignResult } from './results.ts';

// The open design's one conversation. The server stores it; this store holds
// what the panel renders: the restored history plus the live run streaming
// into its last turn. Opening another design drops the live view (the run, if
// any, keeps going on the server and is restored from history on return).

type Session = Parameters<typeof cancel>[0];

type Phase = 'idle' | 'submitted' | 'streaming' | 'error';

interface Conversation {
    designId?: string;
    /** History for designId has loaded at least once. */
    ready: boolean;
    loadError: string;
    turns: ChatTurn[];
    experimentId?: string;
    phase: Phase;
    notice: string;
    session?: Session;
    seenIterations: number;
    progress: RunProgress;
    /** A prompt the server never accepted; retrying reuses its id. */
    failed?: { text: string; clientMessageId: string };
}

const initial: Conversation = {
    ready: false,
    loadError: '',
    turns: [],
    phase: 'idle',
    notice: '',
    seenIterations: 0,
    progress: {},
    session: undefined,
    experimentId: undefined,
    failed: undefined,
};

export const useConversation = create<Conversation>(() => initial);

const update = useConversation.setState;

const get = useConversation.getState;

function busy(phase: Phase) {

    return phase === 'submitted' || phase === 'streaming';
}

/** Refreshes server state (history, design link) after a run; set by useDesignConversation. */
let refreshServer: (designId: string) => void = () => {};

type Active = {
    controller: AbortController;
    run: RunState;
    assistantId: string;
    finished: PromiseWithResolvers<void>;
    lastEvent: number;
    /** Give up after this long without events. */
    limit: number;
    draft?: AbortController;
    sketches: ReturnType<typeof sketchQueue>;
    revision?: number;
    showingDraft: boolean;
    saved: DesignPreview | null;
};

let active: Active | undefined;

/** Stored runs we stopped following; never resumed again in this page. */
const abandoned = new Set<string>();

function isCurrent(run: Active) {

    return active === run && !run.controller.signal.aborted;
}

function stopWatching() {

    active?.sketches.clear();
    playback.live(null);
    active?.draft?.abort();
    active?.controller.abort(new ChatError('Closed'));
    active = undefined;
}

function patchTurn(id: string, patch: (turn: ChatTurn) => ChatTurn) {

    update({ turns: get().turns.map((turn) => (turn.id === id ? patch(turn) : turn)) });
}

function render(current: Active) {

    const text = replyText(current.run);

    const tools = replyTools(current.run);

    patchTurn(current.assistantId, (turn) => ({
        ...turn,
        text,
        tools: tools.map((step) => ({ ...turn.tools.find((item) => item.callId === step.callId), ...step })),
    }));

    if ((text || tools.length > 0) && get().phase === 'submitted') update({ phase: 'streaming' });
}

async function showDraft(current: Active, load: (signal: AbortSignal) => Promise<DesignPreview | null>, revision?: number, requestId?: string) {

    current.sketches.clear();
    current.draft?.abort();
    current.revision = undefined;
    playback.live(null);

    const request = new AbortController();

    current.draft = request;

    const { experimentId, sessionId } = current.run;

    let png: string | null = null;

    try {

        const draft = await load(request.signal);

        if (!draft || request.signal.aborted || !isCurrent(current)) return;

        const { samples, ...model } = draft;

        current.showingDraft = true;
        current.revision = revision;
        useAssembly.getState().display(model);

        if (requestId && experimentId) {

            const course = draft.samples && draft.parts.some((p) => p.id === 'chassis') ? await loadCourse(experimentId).catch(() => undefined) : undefined;

            if (request.signal.aborted || !isCurrent(current)) return;
            png = renderReview(draft, course);

            if (png) update({ progress: { ...get().progress, review: { requestId, iterationId: model.iterationId, png, findings: '', observing: false } } });
        } else if (get().notice === 'Building 3D model…') update({ notice: 'Preview updated. Still designing…' });
    } catch {

        if (!request.signal.aborted && isCurrent(current)) update({ notice: 'Waiting for the next preview…' });
    } finally {

        if (experimentId && sessionId && requestId && revision && !request.signal.aborted && isCurrent(current)) {

            try {

                await submitScreenshot({ experimentId, sessionId, requestId, revision, png });
            } catch {

                if (!request.signal.aborted && isCurrent(current)) update({ notice: 'Visual review unavailable.', progress: { ...get().progress, review: undefined } });
            }
        }
    }
}

function effect(current: Active, event: Parameters<typeof noteEngineering>[0]) {

    const progress = advanceProgress(get().progress, event);

    if (progress !== get().progress) update({ progress });

    if (event.type === 'agent.motion') {

        if (event.revision === current.revision) playback.live({ time: event.time, transforms: event.transforms });

        return;
    }

    const turn = get().turns.find((item) => item.id === current.assistantId);

    const engineering = noteEngineering(event, turn?.result ?? resultForIteration(get().seenIterations), get().seenIterations);

    if (engineering) {

        update({ seenIterations: engineering.seenIterations });
        patchTurn(current.assistantId, (item) => ({ ...item, result: engineering.result }));
    }

    switch (event.type) {
        case 'agent.message':
            if (event.message) update({ phase: 'streaming', notice: '' });
            break;
        case 'agent.tool.started':
            update({ phase: 'streaming', notice: event.tool === 'read_file' || event.tool === 'Read' ? 'Reading design…' : 'Working on design…' });
            break;
        case 'agent.building':
            update({ notice: 'Building 3D model…' });
            break;
        case 'agent.sketch':
            if (!current.saved && !current.draft) current.sketches.add(event.part);
            break;
        case 'agent.progress': {

            update({ notice: event.message });

            if (event.iteration) {

                const { id } = event.iteration;

                void showDraft(current, () => revisionPreview(event.experimentId, id));
            }

            break;
        }

        case 'agent.preview': {

            const { experimentId, sessionId, revision, requestId } = event;

            if (requestId) update({ notice: 'Preparing visual review…' });
            void showDraft(current, (signal) => loadDraft({ experimentId, sessionId, revision }, signal), revision, requestId);
            break;
        }

        case 'agent.completed':
            update(event.preview ? { session: undefined, notice: 'Loading model…' } : { notice: replyText(current.run).trim() ? '' : 'Request complete.' });
            break;
        case 'agent.failed':
            update({ phase: 'error', notice: event.reason });
            break;
        case 'agent.cancelled':
            update({ notice: 'Stopped.' });
            break;
    }
}

function handlers(current: Active) {

    return {
        onEvent: (event: Parameters<typeof effect>[1]) => {

            if (!isCurrent(current)) return;

            const { run, accepted } = receive(current.run, event, get().designId);

            if (accepted.length === 0) {

                current.run = run;

                return;
            }

            current.run = run;
            current.lastEvent = Date.now();

            for (const item of accepted) effect(current, item);

            if (event.type !== 'agent.motion') render(current);

            if (run.status !== 'running') current.finished.resolve();
        },
        onLost: () => {

            if (!isCurrent(current)) return;

            void storedReply(current).then((stored) => {

                if (stored && stored.status !== 'pending' && stored.status !== 'streaming') current.finished.resolve();
                else current.finished.reject(new ChatError('Lost the live connection. The run may still finish; its saved reply appears when it does.'));
            });
        },
    };
}

async function storedReply(current: Active): Promise<ChatMessage | undefined> {

    try {

        return (await loadHistory(current.run.designId, current.controller.signal)).find((message) => message.id === current.assistantId);
    } catch {

        return undefined;
    }
}

function begin(run: RunState, assistantId: string, limit: number): Active {

    stopWatching();

    const controller = new AbortController();

    const current: Active = {
        controller,
        run,
        assistantId,
        finished: Promise.withResolvers<void>(),
        lastEvent: Date.now(),
        limit,
        showingDraft: false,
        saved: useAssembly.getState().latest,
        sketches: sketchQueue((part) => {

            if (!isCurrent(current)) return;
            current.showingDraft = true;
            useAssembly.getState().sketch(part);
            update({ notice: 'Sketching ' + part.name + '…' });
        }),
    };

    current.finished.promise.catch(() => {});
    controller.signal.addEventListener('abort', () => current.finished.reject(controller.signal.reason), { once: true });
    active = current;
    update({ progress: {} });

    if (current.saved && current.saved !== useAssembly.getState().model) useAssembly.getState().display(current.saved);

    return current;
}

/** Waits for a terminal event; checks the stored reply when events go quiet. */
async function waitForEnd(current: Active) {

    const poll = setInterval(() => {

        const quiet = Date.now() - current.lastEvent;

        if (quiet < 20000 || !isCurrent(current)) return;

        void storedReply(current).then((stored) => {

            if (stored && stored.status !== 'pending' && stored.status !== 'streaming') current.finished.resolve();
            else if (Date.now() - current.lastEvent > current.limit) {

                abandoned.add(current.assistantId);
                current.finished.reject(new ChatError('The run stopped reporting progress. Its saved reply is shown.'));
            }
        });
    }, 10000);

    try {

        await current.finished.promise;
    } finally {

        clearInterval(poll);
    }
}

/** Ends the live view: final model, settled phase, then a history re-read. */
async function settle(current: Active, error?: unknown) {

    current.draft?.abort();

    if (!isCurrent(current)) return;

    current.sketches.clear();
    playback.live(null);

    if (error !== undefined)
        update({ phase: 'error', notice: error instanceof ChatError ? error.message : 'Could not connect to the design agent. Check the server and try again.' });

    const { experimentId, built, status } = current.run;

    if (built && experimentId) {

        try {

            const preview = await loadPreview(experimentId);

            if (!isCurrent(current)) return;
            useAssembly.getState().display(preview);
            current.showingDraft = false;
            update({ notice: replyText(current.run).trim() ? '' : 'Model ready.' });
        } catch (failure) {

            if (!isCurrent(current)) return;
            update({ phase: 'error', notice: failure instanceof ChatError ? failure.message : 'Could not load the new model.' });
        }
    }

    if (current.showingDraft && !built) useAssembly.getState().display(current.saved);

    stopWatching();

    const phase = get().phase === 'error' || status === 'failed' ? 'error' : 'idle';

    const review = get().progress.review;

    update({ phase, session: undefined, progress: built && phase === 'idle' && review?.findings ? { review } : {} });
    refreshServer(current.run.designId);
}

async function follow(current: Active, experimentId: string) {

    try {

        await watchEvents(experimentId, handlers(current), current.controller.signal, current.run.sessionId);
        await waitForEnd(current);
        await settle(current);
    } catch (error) {

        await settle(current, error);
    }
}

/** Re-attaches to a run the server still reports as live (after a refresh or reopen). */
function resume(designId: string, experimentId: string, tail: ChatMessage) {

    if (!tail.sessionId || abandoned.has(tail.id) || active) return;

    const turn = toTurn(tail);

    const run = createRun({ designId, experimentId, sessionId: tail.sessionId, base: tail.content, since: tail.updatedAt, tools: turn.tools });

    const current = begin(run, tail.id, 60000);

    update({ phase: 'streaming', session: { experimentId, sessionId: tail.sessionId }, notice: 'Reconnecting to the run…' });
    void follow(current, experimentId).then(() => {

        if (get().notice === 'Reconnecting to the run…') update({ notice: '' });
    });
}

/** Puts stored history into the panel unless a live run owns it right now. */
function hydrate(designId: string, messages: ChatMessage[], experimentId: string | undefined) {

    const state = get();

    if (state.designId !== designId || active) return;

    let turns = mergeTurns(toTurns(messages), state.turns);

    const { failed } = state;

    if (failed && !messages.some((message) => message.role === 'user' && message.content === failed.text))
        turns = [...turns, { id: failed.clientMessageId, role: 'user', text: failed.text, tools: [] }];

    const seenIterations = turns.reduce((count, turn) => Math.max(count, (turn.result?.iterationIndex ?? -1) + 1), 0);

    update({ turns, seenIterations, ready: true, loadError: '', experimentId: state.experimentId ?? experimentId });

    const tail = liveTail(messages);

    const experiment = get().experimentId;

    if (tail && experiment) resume(designId, experiment, tail);
}

/** Shows `designId`'s conversation; undefined closes it. Same id is a no-op. */
export function openDesign(designId: string | undefined) {

    if (get().designId === designId) return;
    stopWatching();
    useAssembly.getState().display(null);
    update({ ...initial, designId });
}

async function send(text: string, clientMessageId: string) {

    const state = get();

    const designId = state.designId;

    if (!text || !designId || !state.ready || busy(state.phase) || active) return;

    const assistantId = 'reply-' + clientMessageId;

    update({
        turns: [
            ...state.turns.filter((turn) => turn.id !== clientMessageId),
            { id: clientMessageId, role: 'user', text, tools: [] },
            { id: assistantId, role: 'assistant', text: '', tools: [] },
        ],
        phase: 'submitted',
        notice: '',
        failed: undefined,
    });

    const current = begin(createRun({ designId, experimentId: state.experimentId }), assistantId, 390000);

    const events = handlers(current);

    let sent = false;

    try {

        // A linked experiment can be watched before sending, so no event is missed.
        if (state.experimentId) await watchEvents(state.experimentId, events, current.controller.signal);

        const result = await sendMessage({ designId, clientMessageId, message: text });

        sent = true;

        if (!isCurrent(current)) {

            // The user may have reopened this project before the server assigned its session.
            refreshServer(designId);

            return;
        }

        current.assistantId = result.assistantMessage.id;
        update({
            turns: get().turns.map((turn) =>
                turn.id === clientMessageId ? { ...turn, id: result.userMessage.id } : turn.id === assistantId ? { ...turn, id: result.assistantMessage.id } : turn,
            ),
            experimentId: result.experimentId,
            session: { experimentId: result.experimentId, sessionId: result.sessionId },
            notice: current.saved ? 'Reviewing assembly…' : 'Reading request…',
        });

        const started = startSession(current.run, result, designId);

        current.run = started.run;

        for (const item of started.accepted) effect(current, item);
        render(current);

        if (!state.experimentId) {

            refreshServer(designId);

            // First message: the experiment exists only now. Anything emitted
            // before the stream connected is recovered from stored history.
            await watchEvents(result.experimentId, events, current.controller.signal, result.sessionId);

            const stored = await storedReply(current);

            if (stored && stored.status !== 'pending' && stored.status !== 'streaming') current.finished.resolve();
        }

        if (current.run.status !== 'running') current.finished.resolve();
        await waitForEnd(current);
        await settle(current);
    } catch (error) {

        if (!sent && isCurrent(current)) {

            update({ failed: { text, clientMessageId }, turns: get().turns.filter((turn) => turn.id !== assistantId) });
        }

        await settle(current, error);
    }
}

export async function openDesignResult(result: DesignResult) {

    const { experimentId, designId } = get();

    if (!experimentId || active) return;

    const before = useAssembly.getState().model;

    const unchanged = () => !active && get().designId === designId && useAssembly.getState().model === before;

    try {

        const { items } = await loadIterations(experimentId, AbortSignal.timeout(10000));

        const iteration = items[result.iterationIndex];

        if (iteration && iteration.id !== before?.iterationId) {

            const model = await revisionPreview(experimentId, iteration.id);

            if (!unchanged()) return;
            useAssembly.getState().inspect(model);
        } else if (!unchanged()) return;
        focusResult(result);
    } catch {

        if (unchanged()) update({ notice: 'Could not open this iteration.' });
    }
}

export function useSendPrompt() {

    return ({ text }: { text: string }) => void send(text.trim(), crypto.randomUUID());
}

/** Re-sends the prompt the server never accepted, with the same id. */
export function retryPrompt() {

    const { failed } = get();

    if (failed) void send(failed.text, failed.clientMessageId);
}

export async function stopPrompt() {

    const { session, phase } = get();

    if (!session || !busy(phase)) return;

    const experimentId = session.experimentId;

    update({ notice: 'Stopping…' });

    try {

        await cancel(session);
    } catch {

        if (get().experimentId === experimentId && get().notice === 'Stopping…') update({ notice: 'Could not stop the request. Try again.' });
    }
}

export const historyKey = (designId: string) => ['chat-history', designId] as const;

/**
 * Opens `design` in the panel and keeps it in step with the server: loads
 * its stored conversation, re-reads it after each run, on reconnect and on
 * refresh, and shows its saved model. Mount once, on the workspace page.
 */
export function useDesignConversation(design: DesignRecord | undefined) {

    const client = useQueryClient();

    const refreshDesign = useRefreshDesign();

    const designId = design?.id;

    useEffect(() => {

        openDesign(designId);

        return () => openDesign(undefined);
    }, [designId]);

    useEffect(() => {

        refreshServer = (id) => {

            void client.invalidateQueries({ queryKey: historyKey(id) });
            refreshDesign(id);
        };

        return () => {

            refreshServer = () => {};
        };
    }, [client, refreshDesign]);

    const history = useQuery({
        queryKey: historyKey(designId ?? ''),
        queryFn: ({ signal }) => loadHistory(designId ?? '', signal),
        enabled: Boolean(designId),
        retry: 1,
        refetchOnWindowFocus: false,
    });

    const { data, error, isError, isFetchedAfterMount } = history;

    useEffect(() => {

        // A cached streaming turn may have finished while another project was open.
        if (designId && data && (isFetchedAfterMount || !liveTail(data))) hydrate(designId, data, design?.experimentId);
    }, [data, designId, design?.experimentId, isFetchedAfterMount]);

    useEffect(() => {

        if (designId && isError && !get().ready && get().designId === designId)
            update({ loadError: error instanceof ChatError ? error.message : 'Could not load this conversation.' });
    }, [designId, isError, error]);

    const experimentId = design?.experimentId;

    const live = useConversation((state) => busy(state.phase));

    const preview = useQuery({
        queryKey: ['preview', experimentId],
        queryFn: () => loadPreview(experimentId ?? ''),
        enabled: Boolean(experimentId) && !live,
        retry: false,
        refetchOnWindowFocus: false,
    });

    useEffect(() => {

        if (preview.data && !active && get().designId === designId) useAssembly.getState().display(preview.data);
    }, [preview.data, designId]);

    return { retry: () => void history.refetch() };
}
