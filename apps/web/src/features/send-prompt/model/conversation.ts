import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { create } from 'zustand';

import { CHAT_MESSAGE_MAX, type Addition, type ChatMessage, type DesignPreview, type DesignRecord, type TeamAgent, type TeamMember } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { DESIGN_HISTORY_KEY, history as loadIterations, playback, revisionPreview } from '@/entities/simulation';
import { useRefreshDesign } from '@/entities/workspace';

import { ChatError, addToRun as postAddition, cancel, loadDraft, loadHistory, loadPreview, sendMessage, watchEvents } from '../api/agent.ts';

import { isWaiting } from './activity.ts';
import { liveTail, mergeTurns, toTurn, toTurns } from './messages.ts';
import { useModelChoice, useTeamChoice } from './models.ts';
import { advanceProgress, type RunProgress } from './progress.ts';
import { createRun, receive, replyText, replyTools, rebase, startSession, type RunState } from './reconcile.ts';
import { applyViewport, resultForIteration, rewindTo, noteEngineering, type DesignResult } from './results.ts';
import { latestTeam } from './saved-team.ts';
import { sketchQueue } from './sketches.ts';
import { ableToRun } from './team-setup.ts';

import type { ChatTurn, TurnAddition } from './turns.ts';

export type { ChatTurn, ToolStep, TurnAddition } from './turns.ts';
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
    /** What the agent is doing right now, or how the last run ended. */
    notice: string;
    /** When the notice last changed, for the elapsed time of the current step. */
    noticeAt?: number;
    /** When the live run began, for its elapsed time. */
    startedAt?: number;
    session?: Session;
    seenIterations: number;
    progress: RunProgress;
    /** A prompt the server never accepted; retrying reuses its id. */
    failed?: { text: string; clientMessageId: string; /** Messages from before it, which may say the same. */ known: readonly string[] };
    /** The live view broke off while the run may still go on; its stored reply tells how it ends. */
    lost?: boolean;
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

/** Names what the agent is doing; saying the same thing again keeps its elapsed time. */
function say(notice: string) {

    if (get().notice !== notice) update({ notice, noticeAt: Date.now() });
}

/** Refreshes server state (history, design link) after a run; set by useDesignConversation. */
let refreshServer: (designId: string) => void = () => {};

/** Who is in the person's team; set by useDesignConversation and kept for a message that is on its way when its page closes. */
let askTeam = (): Promise<readonly TeamAgent[]> => Promise.reject(new ChatError('Could not load your team. Try again.'));

/**
 * Give up on a run after this long without events. A run can take 45 minutes and be quiet
 * for much of it, so the limit is longer than any run; the stored reply, read whenever
 * events go quiet, is what normally ends a run whose last event was missed.
 */
const QUIET_LIMIT = 50 * 60000;

type Active = {
    controller: AbortController;
    run: RunState;
    assistantId: string;
    finished: PromiseWithResolvers<void>;
    lastEvent: number;
    draft?: AbortController;
    /** The open event stream. */
    stream?: AbortController;
    reconnecting?: boolean;
    /** Stop was pressed before the server named the run. */
    stopping?: boolean;
    sketches: ReturnType<typeof sketchQueue>;
    revision?: number;
    showingDraft: boolean;
    saved: DesignPreview | null;
    /** What the user just added, until the run's events name it. */
    adding: TurnAddition[];
};

let active: Active | undefined;

/** Stored runs we stopped following; never resumed again in this page. */
const abandoned = new Set<string>();

function isCurrent(run: Active) {

    return active === run && !run.controller.signal.aborted;
}

function stopWatching() {

    active?.sketches.clear();
    active?.draft?.abort();
    active?.controller.abort(new ChatError('Closed'));
    active = undefined;
    // The last simulated pose belongs to the run, not to the next model.
    playback.live(null);
}

function hasEnded({ status }: ChatMessage) {

    return status !== 'pending' && status !== 'streaming';
}

function patchTurn(id: string, patch: (turn: ChatTurn) => ChatTurn) {

    update({ turns: get().turns.map((turn) => (turn.id === id ? patch(turn) : turn)) });
}

function render(current: Active) {

    const text = replyText(current.run);

    const tools = replyTools(current.run);

    const { additions } = current.run;

    patchTurn(current.assistantId, (turn) => ({
        ...turn,
        text,
        activity: current.run.activity,
        team: current.run.team,
        additions: [...additions, ...current.adding.filter(({ id }) => !additions.some((addition) => addition.id === id))],
        tools: tools.map((step) => ({ ...turn.tools.find((item) => item.callId === step.callId), ...step })),
    }));

    if ((text || current.run.activity.length > 0) && get().phase === 'submitted') update({ phase: 'streaming' });
}

const toolNotices: Record<string, string> = {
    read_file: 'Reading the design files…',
    Read: 'Reading the design files…',
    write: 'Writing the design files…',
    Write: 'Writing the design files…',
    search_replace: 'Editing the design files…',
    Edit: 'Editing the design files…',
    check_design: 'Checking the model…',
    run_simulation: 'Running the simulation…',
    set_environment: 'Building the test environment…',
    view_design: 'Looking at the model…',
    show_parts: 'Showing parts…',
    apply_edits: 'Building the model…',
    measure_design: 'Measuring the model…',
    stress_test: 'Testing how much a part can take…',
    cad_reference: 'Reading the CAD reference…',
    delegate: 'Bringing in specialists…',
    wait_for_team: 'Waiting for the team…',
};

/** How the run ended, on the turn itself; the stored reply says the same once it is read again. */
function finishTurn(current: Active, event: { timestamp: string; preview?: boolean }, status: ChatTurn['status'], reason?: string) {

    patchTurn(current.assistantId, (turn) => ({
        ...turn,
        status,
        finishedAt: event.timestamp,
        ...(reason ? { reason } : {}),
        ...(status !== 'complete' && event.preview ? { kept: true } : {}),
    }));
}

/** Puts a version of the design into the viewport once it has loaded, unless a newer one came meanwhile. */
async function showDraft(
    current: Active,
    load: (signal: AbortSignal) => Promise<DesignPreview | null>,
    { revision, quiet }: { /** Only motion of this draft may play on it. */ revision?: number; quiet?: boolean } = {},
) {

    current.sketches.clear();
    current.draft?.abort();
    current.revision = undefined;
    playback.live(null);

    const request = new AbortController();

    current.draft = request;

    try {

        const draft = await load(request.signal);

        if (!draft || request.signal.aborted || !isCurrent(current)) return;

        current.showingDraft = true;
        current.revision = revision;
        useAssembly.getState().display(draft);

        if (get().notice === 'Building 3D model…') say('Preview updated. Still designing…');
    } catch {

        if (!request.signal.aborted && isCurrent(current) && !quiet) say('Waiting for the next preview…');
    }
}

/** Shows a tested version, which the timeline can replay. */
function showIteration(current: Active, experimentId: string, iterationId: string) {

    if (useAssembly.getState().model?.iterationId !== iterationId) void showDraft(current, () => revisionPreview(experimentId, iterationId));
}

function effect(current: Active, event: Parameters<typeof noteEngineering>[0]) {

    const progress = advanceProgress(get().progress, event);

    if (progress !== get().progress) update({ progress });

    if (event.type === 'agent.motion') {

        // The model it belongs to may still be loading.
        if (event.revision === current.revision) applyViewport(event);

        return;
    }

    const turn = get().turns.find((item) => item.id === current.assistantId);

    const engineering = noteEngineering(event, turn?.result ?? resultForIteration(get().seenIterations), get().seenIterations);

    if (engineering) {

        update({ seenIterations: engineering.seenIterations });
        patchTurn(current.assistantId, (item) => ({ ...item, result: engineering.result }));
    }

    applyViewport(event);

    // While specialists work, the lead's line stays on the hand-over; the log shows who does what.
    const aside = ('actor' in event && Boolean(event.actor)) || isWaiting(current.run.activity);

    switch (event.type) {
        case 'agent.started':
            update({ phase: 'streaming' });
            break;
        case 'agent.progress':
            update({ phase: 'streaming' });

            if (!aside && event.kind !== 'note') say(event.message);

            if (event.iteration) showIteration(current, event.experimentId, event.iteration.id);
            break;
        case 'agent.review':
            if (event.iterationId) showIteration(current, event.experimentId, event.iterationId);
            break;
        case 'agent.message':
            if (!event.message) break;
            update({ phase: 'streaming' });
            say('Writing the reply…');
            break;
        case 'agent.tool.started':
            update({ phase: 'streaming' });

            if (!event.actor) say(event.label ?? toolNotices[event.tool] ?? 'Working on the design…');
            break;
        case 'agent.tool.completed':
            if (!aside) say('Thinking…');
            break;
        case 'agent.addition.read':
            say('Reading your message…');
            break;
        case 'agent.building':
            if (!aside) say('Building 3D model…');
            break;
        case 'agent.sketch':
            if (!current.saved && !current.draft) current.sketches.add(event.part);
            break;
        case 'agent.preview':
            void showDraft(current, (signal) => loadDraft({ experimentId: event.experimentId, sessionId: event.sessionId, revision: event.revision }, signal), {
                revision: event.revision,
                quiet: aside,
            });
            break;

        case 'agent.completed':
            finishTurn(current, event, 'complete');
            update(event.preview ? { session: undefined, notice: 'Loading model…' } : { notice: replyText(current.run).trim() ? '' : 'Request complete.' });
            break;
        case 'agent.failed':
            finishTurn(current, event, 'failed', event.reason);
            update({ phase: 'error', notice: event.reason });
            break;
        case 'agent.cancelled':
            finishTurn(current, event, 'cancelled', event.reason);
            update({ notice: '' });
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

            if (isCurrent(current)) void reconnect(current);
        },
    };
}

/** Follows the run's events; a new stream takes the place of the one before it. */
function listen(current: Active, experimentId: string) {

    current.stream?.abort();
    current.stream = new AbortController();

    return watchEvents(experimentId, handlers(current), AbortSignal.any([current.controller.signal, current.stream.signal]), current.run.sessionId);
}

/** Pauses before each new attempt, long enough together for a laptop to find its network after sleep. */
const retries = [1500, 4000, 12000];

/** A long run outlives a dropped connection: picks the stream up again while the server still works on the reply. */
async function reconnect(current: Active) {

    const { experimentId } = current.run;

    if (current.reconnecting) return;
    current.reconnecting = true;
    say('Reconnecting to the run…');

    for (const pause of retries) {

        await new Promise((resolve) => setTimeout(resolve, pause));

        if (!isCurrent(current) || !experimentId) return;

        const connected = await listen(current, experimentId).then(
            () => true,
            () => false,
        );

        // Read once the stream is open, so nothing is lost between the two.
        const stored = await storedReply(current);

        if (!isCurrent(current)) return;

        if (stored && hasEnded(stored)) {

            current.finished.resolve();

            return;
        }

        if (!connected || !stored) continue;
        current.reconnecting = false;
        current.run = rebase(current.run, stored);
        current.lastEvent = Date.now();
        render(current);

        if (get().notice === 'Reconnecting to the run…') say('Working on the design…');

        return;
    }

    current.finished.reject(new ChatError('Lost the live connection. The run may still finish; its saved reply appears when it does.'));
}

async function storedReply(current: Active): Promise<ChatMessage | undefined> {

    try {

        return (await loadHistory(current.run.designId, current.controller.signal)).find((message) => message.id === current.assistantId);
    } catch {

        return undefined;
    }
}

function begin(run: RunState, assistantId: string): Active {

    stopWatching();

    const controller = new AbortController();

    const current: Active = {
        controller,
        run,
        assistantId,
        finished: Promise.withResolvers<void>(),
        lastEvent: Date.now(),
        showingDraft: false,
        adding: [],
        saved: useAssembly.getState().latest,
        sketches: sketchQueue((part) => {

            if (!isCurrent(current)) return;
            current.showingDraft = true;
            useAssembly.getState().sketch(part);
            say('Sketching ' + part.name + '…');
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

            if (stored && hasEnded(stored)) {

                current.finished.resolve();

                return;
            }

            if (!isCurrent(current)) return;

            // The server logged steps that never arrived: the connection looks open but is dead.
            if (stored?.activity?.some(({ id }) => !current.run.activity.some((entry) => entry.id === id))) {

                void reconnect(current);

                return;
            }

            if (Date.now() - current.lastEvent > QUIET_LIMIT) {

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
        update({
            phase: 'error',
            notice: error instanceof ChatError ? error.message : 'Could not connect to the design agent. Check the server and try again.',
            lost: !get().failed,
        });

    const { experimentId, built, status } = current.run;

    if (built && experimentId) {

        try {

            const preview = await loadPreview(experimentId);

            if (!isCurrent(current)) return;
            useAssembly.getState().display(preview);
            current.showingDraft = false;

            // Why a run did not finish stays in place; the model it left is shown either way.
            if (status === 'completed') update({ notice: replyText(current.run).trim() ? '' : 'Model ready.' });
        } catch (failure) {

            if (!isCurrent(current)) return;
            update({ phase: 'error', notice: failure instanceof ChatError ? failure.message : 'Could not load the new model.' });
        }
    }

    if (current.showingDraft && !built) useAssembly.getState().display(current.saved);

    stopWatching();

    const phase = get().phase === 'error' || status === 'failed' ? 'error' : 'idle';

    const review = get().progress.review;

    // Without a last event nothing replaced the line about the work.
    update({
        phase,
        session: undefined,
        progress: built && phase === 'idle' && review?.findings ? { review } : {},
        ...(phase === 'idle' && status === 'running' ? { notice: '' } : {}),
    });
    refreshServer(current.run.designId);
}

async function follow(current: Active, experimentId: string) {

    try {

        await listen(current, experimentId);

        if (get().notice === 'Reconnecting to the run…') say('Working on the design…');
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

    const run = createRun({
        designId,
        experimentId,
        sessionId: tail.sessionId,
        base: tail.content,
        since: tail.updatedAt,
        tools: turn.tools,
        activity: turn.activity,
        team: turn.team,
        additions: tail.additions,
    });

    const current = begin(run, tail.id);

    update({
        phase: 'streaming',
        session: { experimentId, sessionId: tail.sessionId },
        notice: 'Reconnecting to the run…',
        noticeAt: Date.now(),
        startedAt: Date.parse(tail.createdAt),
        lost: false,
    });
    void follow(current, experimentId);
}

/** Puts stored history into the panel unless a live run owns it right now. */
function hydrate(designId: string, messages: ChatMessage[], experimentId: string | undefined) {

    const state = get();

    if (state.designId !== designId) return;

    if (active) {

        // The reply ended while this page was away, or its last event never arrived.
        const { assistantId, finished } = active;

        if (messages.some((message) => message.id === assistantId && hasEnded(message))) finished.resolve();

        return;
    }

    let turns = mergeTurns(toTurns(messages), state.turns);

    const { failed } = state;

    if (failed && !messages.some((message) => message.role === 'user' && message.content === failed.text && !failed.known.includes(message.id)))
        turns = [...turns, { id: failed.clientMessageId, role: 'user', text: failed.text, tools: [] }];

    const seenIterations = turns.reduce((count, turn) => Math.max(count, (turn.result?.iterationIndex ?? -1) + 1), 0);

    update({ turns, seenIterations, ready: true, loadError: '', experimentId: state.experimentId ?? experimentId });

    const last = messages.at(-1);

    if (state.lost && last && hasEnded(last)) update({ lost: false, ...(last.status === 'complete' ? { phase: 'idle', notice: '' } : { notice: last.reason ?? '' }) });

    const tail = liveTail(messages);

    const experiment = get().experimentId;

    if (tail && experiment) resume(designId, experiment, tail);
}

/** Shows `designId`'s conversation; undefined closes it. Same id is a no-op. */
export function openDesign(designId: string | undefined) {

    if (get().designId === designId) return;
    stopWatching();
    useAssembly.getState().display(null);
    // Replaces everything: a leftover experiment would point edits at the previous project.
    update({ ...initial, designId }, true);
}

/** Shows the iteration a result card stands for, from its start. */
export async function openDesignResult(result: DesignResult) {

    const { experimentId } = get();

    const { latest, model } = useAssembly.getState();

    try {

        const iteration = experimentId && (await loadIterations(experimentId, AbortSignal.timeout(15000))).items[result.iterationIndex]?.id;

        if (experimentId && iteration && iteration !== model?.iterationId) {

            const chosen = iteration === latest?.iterationId ? latest : await revisionPreview(experimentId, iteration);

            // A run or another project may have changed the model meanwhile.
            if (useAssembly.getState().latest !== latest) return;
            useAssembly.getState().inspect(chosen);
        }
    } catch {

        // The model on screen stays; the timeline's own list says when iterations do not load.
    }

    rewindTo(result);
}

async function send(text: string, clientMessageId: string) {

    const state = get();

    const designId = state.designId;

    // After an error the model of the last run may still be loading; the new run takes over.
    if (!text || !designId || !state.ready || busy(state.phase)) return;

    const assistantId = 'reply-' + clientMessageId;

    const known = state.turns.map((turn) => turn.id).filter((id) => id !== clientMessageId);

    update({
        turns: [
            ...state.turns.filter((turn) => turn.id !== clientMessageId),
            { id: clientMessageId, role: 'user', text, tools: [] },
            { id: assistantId, role: 'assistant', text: '', tools: [], startedAt: new Date().toISOString() },
        ],
        phase: 'submitted',
        notice: '',
        noticeAt: Date.now(),
        startedAt: Date.now(),
        failed: undefined,
        lost: false,
    });

    const current = begin(createRun({ designId, experimentId: state.experimentId }), assistantId);

    let sent = false;

    try {

        // A linked experiment can be watched before sending, so no event is missed.
        if (state.experimentId) await listen(current, state.experimentId);

        const { team } = useTeamChoice.getState();

        // Saved with the account, so it has to be here before a run may start without it.
        const agents = team ? ableToRun(await askTeam()) : [];

        const result = await sendMessage({
            designId,
            clientMessageId,
            message: text,
            model: useModelChoice.getState().model,
            ...(team ? { team: true, ...(agents.length ? { agents: [...agents] } : {}) } : {}),
        });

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
        });

        if (current.stopping) void stopPrompt();
        else say(current.saved ? 'Reviewing the current design…' : 'Reading your request…');

        const started = startSession(current.run, result, designId);

        current.run = started.run;

        for (const item of started.accepted) effect(current, item);
        render(current);

        if (!state.experimentId) {

            // The first message links the experiment and gives an unnamed project its name.
            refreshServer(designId);

            // First message: the experiment exists only now. Anything emitted
            // before the stream connected is recovered from stored history.
            await listen(current, result.experimentId);

            const stored = await storedReply(current);

            if (stored && hasEnded(stored)) current.finished.resolve();
        }

        if (current.run.status !== 'running') current.finished.resolve();
        await waitForEnd(current);
        await settle(current);
    } catch (error) {

        if (!sent && isCurrent(current)) {

            update({ failed: { text, clientMessageId, known }, turns: get().turns.filter((turn) => turn.id !== assistantId) });
        }

        await settle(current, error);
    }
}

const nobody: readonly TeamMember[] = [];

/** The agents at work on the running reply, lead first; empty when no run or no team is live. */
export function useLiveTeam(): readonly TeamMember[] {

    return useConversation((state) => (busy(state.phase) ? (state.turns.at(-1)?.team ?? nobody) : nobody));
}

/** Returns false, and says why, when the prompt is too long to send. */
export function sendPrompt(prompt: string) {

    const text = prompt.trim();

    if (text.length > CHAT_MESSAGE_MAX) {

        update({ phase: 'error', notice: 'This prompt is too long. Shorten it to ' + CHAT_MESSAGE_MAX.toLocaleString('en-US') + ' characters.' });

        return false;
    }

    void send(text, crypto.randomUUID());

    return true;
}

/**
 * Gives the live run a message it reads after its current step, in the conversation it is in.
 * False when the run no longer takes one: the message is then a request of its own.
 */
export async function addToRun(prompt: string) {

    const current = active;

    const text = prompt.trim();

    const { designId, session } = get();

    if (!current || !designId || !session || !text || text.length > CHAT_MESSAGE_MAX || current.run.status !== 'running') return false;

    const addition: Addition = { id: crypto.randomUUID(), at: new Date().toISOString(), text };

    const keep = (kept: TurnAddition[]) => {

        current.adding = [...current.adding.filter(({ id }) => id !== addition.id), ...kept];

        if (isCurrent(current)) render(current);
        else if (!kept.length) patchTurn(current.assistantId, (turn) => ({ ...turn, additions: turn.additions?.filter(({ id }) => id !== addition.id) }));
    };

    const arrived = () => current.run.additions.some(({ id }) => id === addition.id);

    keep([{ ...addition, sending: true }]);

    // The second attempt settles a lost answer: the server knows the ID when the first one arrived.
    for (let attempt = 0; attempt < 2; attempt++) {

        try {

            const accepted = await postAddition({ designId, additionId: addition.id, message: text });

            keep(accepted || arrived() ? [addition] : []);

            return accepted || arrived();
        } catch {

            if (!isCurrent(current)) break;
        }
    }

    keep(arrived() ? [addition] : []);

    return arrived();
}

/** Re-sends the prompt the server never accepted, with the same id. */
export function retryPrompt() {

    const { failed } = get();

    if (failed) void send(failed.text, failed.clientMessageId);
}

export async function stopPrompt() {

    const { session, phase } = get();

    if (!busy(phase)) return;

    if (!session) {

        // Sent a moment ago; send() stops the run as soon as it has a name.
        if (active?.run.status === 'running') {

            active.stopping = true;
            say('Stopping…');
        }

        return;
    }

    const experimentId = session.experimentId;

    say('Stopping…');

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
            // A run that failed can add a version without changing the design on show.
            void client.invalidateQueries({ queryKey: DESIGN_HISTORY_KEY });
            refreshDesign(id);
        };

        askTeam = () => latestTeam(client);

        return () => {

            refreshServer = () => {};
        };
    }, [client, refreshDesign]);

    const lost = useConversation((state) => Boolean(state.lost));

    const history = useQuery({
        queryKey: historyKey(designId ?? ''),
        queryFn: ({ signal }) => loadHistory(designId ?? '', signal),
        enabled: Boolean(designId),
        retry: 1,
        refetchOnWindowFocus: false,
        refetchInterval: lost ? 10_000 : false,
    });

    const { data, dataUpdatedAt, error, isError, isFetchedAfterMount } = history;

    useEffect(() => {

        // A cached streaming turn may have finished while another project was open.
        if (designId && data && (isFetchedAfterMount || !liveTail(data))) hydrate(designId, data, design?.experimentId);
        // An unchanged answer is news as well: the panel may have skipped it while a run was live.
    }, [data, dataUpdatedAt, designId, design?.experimentId, isFetchedAfterMount]);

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
