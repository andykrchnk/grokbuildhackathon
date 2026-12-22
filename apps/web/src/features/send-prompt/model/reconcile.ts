import { recordActivity, recordAddition, recordTeam, type ActivityEntry, type Addition, type ExperimentEvent, type TeamMember } from '@repo/types';

import { mergeActivity } from './activity.ts';

import type { ToolStep } from './turns.ts';

// One agent run as seen through its live events. Pure, so every rule below is
// tested: events are deduplicated by id, ordered by timestamp, scoped to the
// open design, its experiment and the run's session, and buffered until the
// session id is known (a fast provider can emit before sendMessage returns).

type Part = { eventId: string; at: string; order: number } & ({ kind: 'text'; text: string } | { kind: 'tool'; callId: string } | { kind: 'addition' });

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export type RunState = {
    designId: string;
    experimentId?: string;
    sessionId?: string;
    /** Text stored on the server when the run was resumed; deltas up to `since` are already in it. */
    base: string;
    since?: string;
    seen: ReadonlySet<string>;
    buffered: readonly ExperimentEvent[];
    parts: readonly Part[];
    tools: readonly ToolStep[];
    /** Everything the run did, by the same rules the server stores it with. */
    activity: readonly ActivityEntry[];
    /** The agents working together on the run, as the server last described them. */
    team: readonly TeamMember[];
    /** What the user added while the run worked. */
    additions: readonly Addition[];
    order: number;
    status: RunStatus;
    reason?: string;
    /** The run left a model to load; a run that failed or was stopped can too. */
    built: boolean;
};

export function createRun(input: {
    designId: string;
    experimentId?: string;
    sessionId?: string;
    base?: string;
    since?: string;
    tools?: readonly ToolStep[];
    activity?: readonly ActivityEntry[];
    team?: readonly TeamMember[];
    additions?: readonly Addition[];
}): RunState {

    return {
        designId: input.designId,
        experimentId: input.experimentId,
        sessionId: input.sessionId,
        base: input.base ?? '',
        since: input.since,
        seen: new Set(),
        buffered: [],
        parts: [],
        tools: input.tools ?? [],
        activity: input.activity ?? [],
        team: input.team ?? [],
        additions: input.additions ?? [],
        order: 0,
        status: 'running',
        built: false,
    };
}

const terminal = new Set<ExperimentEvent['type']>(['agent.completed', 'agent.failed', 'agent.cancelled']);

export function isTerminal(event: ExperimentEvent) {

    return terminal.has(event.type);
}

function rank(status: ToolStep['status']) {

    return status === 'active' ? 0 : 1;
}

function upsertTool(tools: readonly ToolStep[], step: ToolStep) {

    const index = tools.findIndex((item) => item.callId === step.callId);

    if (index < 0) return [...tools, step];

    const current = tools[index]!;

    // A completion that arrived first is never undone by a late start.
    const status = rank(step.status) >= rank(current.status) ? step.status : current.status;

    const next = [...tools];

    next[index] = { ...current, ...step, status };

    return next;
}

function apply(run: RunState, event: ExperimentEvent): RunState {

    const order = run.order + 1;

    const part = { eventId: event.eventId, at: event.timestamp, order };

    switch (event.type) {
        case 'agent.message':
            if (!event.message || (run.since && event.timestamp <= run.since)) return { ...run, order };

            return { ...run, order, parts: [...run.parts, { ...part, kind: 'text', text: event.message }] };
        case 'agent.tool.started':
        case 'agent.tool.completed': {

            // The reply is the lead's: what specialists do only shows in the activity log.
            if (event.actor) return { ...run, order };

            const status = event.type === 'agent.tool.started' ? 'active' : event.success ? 'complete' : 'error';

            const parts = run.parts.some((item) => item.kind === 'tool' && item.callId === event.callId)
                ? run.parts
                : [...run.parts, { ...part, kind: 'tool' as const, callId: event.callId }];

            return { ...run, order, parts, tools: upsertTool(run.tools, { callId: event.callId, tool: event.tool, status }) };
        }

        case 'agent.addition.read':
            // What follows answers the user, so it starts a paragraph of its own.
            return { ...run, order, parts: [...run.parts, { ...part, kind: 'addition' }], additions: recordAddition(run.additions, event, replyText(run).trimEnd().length) };
        case 'agent.addition':
            return { ...run, order, additions: recordAddition(run.additions, event, 0) };
        case 'agent.completed':
            return { ...run, order, status: 'completed', built: Boolean(event.preview) };
        case 'agent.failed':
            return { ...run, order, status: 'failed', reason: event.reason, built: Boolean(event.preview) };
        case 'agent.cancelled':
            return { ...run, order, status: 'cancelled', built: Boolean(event.preview) };
        default:
            return { ...run, order };
    }
}

/**
 * Feeds one live event into the run. Returns the next state and the events
 * that were new (including any buffered ones the event released), in order,
 * so the caller can run side effects exactly once per event.
 */
export function receive(run: RunState, event: ExperimentEvent, openDesignId: string | undefined): { run: RunState; accepted: ExperimentEvent[] } {

    if (run.designId !== openDesignId) return { run, accepted: [] };

    if (run.experimentId && event.experimentId !== run.experimentId) return { run, accepted: [] };

    if (run.seen.has(event.eventId)) return { run, accepted: [] };

    const scoped = 'sessionId' in event;

    if (scoped && !run.sessionId) {

        if (run.buffered.some((item) => item.eventId === event.eventId)) return { run, accepted: [] };

        return { run: { ...run, buffered: [...run.buffered, event] }, accepted: [] };
    }

    if (scoped && event.sessionId !== run.sessionId) return { run, accepted: [] };

    const seen = new Set(run.seen).add(event.eventId);

    return { run: apply({ ...run, seen, activity: recordActivity(run.activity, event), team: recordTeam(run.team, event) }, event), accepted: [event] };
}

/** Binds the run to the session sendMessage returned and releases buffered events. */
export function startSession(run: RunState, session: { experimentId: string; sessionId: string }, openDesignId: string | undefined) {

    const buffered = run.buffered;

    let next: RunState = { ...run, experimentId: session.experimentId, sessionId: session.sessionId, buffered: [] };

    const accepted: ExperimentEvent[] = [];

    for (const event of buffered) {

        const result = receive(next, event, openDesignId);

        next = result.run;
        accepted.push(...result.accepted);
    }

    return { run: next, accepted };
}

/** The stored additions, and those that came after it was stored. */
function mergeAdditions(stored: readonly Addition[] = [], live: readonly Addition[]) {

    return [...stored, ...live.filter(({ id }) => !stored.some((addition) => addition.id === id))];
}

/** Continues a run from its stored reply after the stream dropped; only what came later stays on top of it. */
export function rebase(
    run: RunState,
    stored: { content: string; updatedAt: string; activity?: readonly ActivityEntry[]; team?: readonly TeamMember[]; additions?: readonly Addition[] },
): RunState {

    return {
        ...run,
        base: stored.content,
        since: stored.updatedAt,
        parts: run.parts.filter((part) => part.at > stored.updatedAt),
        activity: mergeActivity(stored.activity, run.activity) ?? [],
        team: stored.team ?? run.team,
        additions: mergeAdditions(stored.additions, run.additions),
    };
}

/** The reply text: deltas in timestamp order, a paragraph break after each tool. */
export function replyText(run: RunState) {

    const parts = [...run.parts].sort((a, b) => (a.at === b.at ? a.order - b.order : a.at < b.at ? -1 : 1));

    let text = run.base;

    let afterTool = false;

    for (const part of parts) {

        if (part.kind !== 'text') {

            afterTool = true;
            continue;
        }

        if (afterTool && text.trim()) text = text.trimEnd() + '\n\n';
        afterTool = false;
        text += part.text;
    }

    return text;
}

/** Tool steps in the order they first appeared. */
export function replyTools(run: RunState) {

    const first = new Map<string, Part>();

    for (const part of run.parts) if (part.kind === 'tool' && !first.has(part.callId)) first.set(part.callId, part);

    const position = (step: ToolStep) => {

        const part = first.get(step.callId);

        return part ? ([part.at, part.order] as const) : (['', -1] as const);
    };

    return [...run.tools].sort((a, b) => {

        const [atA, orderA] = position(a);

        const [atB, orderB] = position(b);

        return atA === atB ? orderA - orderB : atA < atB ? -1 : 1;
    });
}
