import {
    recordActivity,
    recordAddition,
    recordTeam,
    type ActivityEntry,
    type Addition,
    type ChatMessage,
    type ChatMessageStatus,
    type ChatToolRef,
    type ExperimentEvent,
    type TeamMember,
} from '@repo/types';

// Pure rules for server-stored chat: how run events become an assistant
// message, when a send is a retry, and when a stored run was interrupted.

export interface RunState {
    content: string;
    tools: ChatToolRef[];
    /** Everything the run did, in order. */
    activity: readonly ActivityEntry[];
    /** The agents that work on it together; empty while one agent does it all. */
    team: readonly TeamMember[];
    /** What the user wrote to it while it worked. */
    additions: readonly Addition[];
    /** Why the run failed, or where the latest version of a stopped run is. */
    reason?: string;
    status: ChatMessageStatus;
    /** Latest iteration the run produced, resolved to an index when the run ends. */
    iterationId?: string;
    /** Separates text that follows a tool call, matching the live chat view. */
    afterTool: boolean;
    seen: ReadonlySet<string>;
}

const TERMINAL = { 'agent.completed': 'complete', 'agent.failed': 'failed', 'agent.cancelled': 'cancelled' } as const satisfies Partial<
    Record<ExperimentEvent['type'], ChatMessageStatus>
>;

const MAX_TOOLS = 200;

export function createRunState(): RunState {

    return { content: '', tools: [], activity: [], team: [], additions: [], status: 'streaming', afterTool: false, seen: new Set() };
}

export function isFinished(status: ChatMessageStatus) {

    return status !== 'pending' && status !== 'streaming';
}

function upsertTool(tools: ChatToolRef[], tool: ChatToolRef) {

    const index = tools.findIndex((entry) => entry.callId === tool.callId);

    if (index >= 0) return tools.map((entry, position) => (position === index ? { ...entry, status: tool.status } : entry));

    return tools.length >= MAX_TOOLS ? tools : [...tools, tool];
}

/**
 * Applies one experiment event to the run's assistant message. Events from
 * other sessions, repeated event IDs and anything after the run finished are
 * ignored, so a replayed stream never duplicates text.
 */
export function reduceRunEvent({ state, event, sessionId }: { state: RunState; event: ExperimentEvent; sessionId: string }): RunState {

    if (isFinished(state.status) || state.seen.has(event.eventId)) return state;

    if (event.type === 'iteration.created') return { ...state, iterationId: event.iterationId, seen: new Set(state.seen).add(event.eventId) };

    if (!('sessionId' in event) || event.sessionId !== sessionId) return state;

    const seen = new Set(state.seen).add(event.eventId);

    return {
        ...reduceReply({ ...state, seen }, event),
        activity: recordActivity(state.activity, event),
        team: recordTeam(state.team, event),
        additions: recordAddition(state.additions, event, state.content.trimEnd().length),
    };
}

function reduceReply(state: RunState, event: ExperimentEvent): RunState {

    switch (event.type) {
        case 'agent.message': {

            if (!event.message) return state;

            const prefix = state.afterTool && state.content.trim() ? state.content.trimEnd() + '\n\n' : state.content;

            return { ...state, content: prefix + event.message, afterTool: false };
        }

        case 'agent.tool.started':
            // The reply is the lead's: what specialists do only shows in the activity log.
            if (event.actor) return state;

            return { ...state, afterTool: true, tools: upsertTool(state.tools, { callId: event.callId.slice(0, 200), tool: event.tool.slice(0, 100), status: 'active' }) };
        case 'agent.tool.completed':
            if (event.actor) return state;

            return {
                ...state,
                tools: upsertTool(state.tools, { callId: event.callId.slice(0, 200), tool: event.tool.slice(0, 100), status: event.success ? 'complete' : 'error' }),
            };
        case 'agent.addition.read':
            // What follows answers the user, so it starts a paragraph of its own.
            return { ...state, afterTool: true };
        case 'agent.failed':
        case 'agent.cancelled':
            return { ...state, status: TERMINAL[event.type], reason: event.reason };
        case 'agent.completed':
            return { ...state, status: TERMINAL[event.type] };
        default:
            return state;
    }
}

export type SendDecision =
    /** The reply was already dispatched: return the stored pair. */
    | { type: 'replay' }
    /** No reply exists yet: create it, then dispatch. */
    | { type: 'reply' }
    /** An earlier attempt never dispatched: take it over and dispatch. */
    | { type: 'claim' }
    /** Another request is dispatching this message right now. */
    | { type: 'busy' };

/** Decides what a send with a known client message ID does, given its stored reply. */
export function decideSend({ reply, live }: { reply: Pick<ChatMessage, 'sessionId' | 'status'> | null; live: boolean }): SendDecision {

    if (!reply) return { type: 'reply' };

    if (reply.sessionId) return { type: 'replay' };

    if (reply.status === 'pending' && live) return { type: 'busy' };

    return { type: 'claim' };
}

/** An open assistant message whose run is no longer live in this server was interrupted. */
export function isInterrupted({ message, live }: { message: Pick<ChatMessage, 'role' | 'status'>; live: boolean }) {

    return message.role === 'assistant' && !isFinished(message.status) && !live;
}

const HISTORY_TURNS = 10;

const HISTORY_CHARACTERS = 12000;

const INTERRUPTED =
    'Your previous run stopped before it finished. The two files hold the latest version that builds, which may lack what you were about to add. Look at it first; when the user asks to continue, finish the earlier request from there without starting over.';

const RESTARTED =
    'The earlier CAD model of this design could not be loaded, so both design files are empty. If the current request needs the model, rebuild it from the conversation first, then apply the request. Tell the user in one sentence that the earlier model was unavailable.';

/** One message as the turns it stands for: what the user added while a reply was written comes before it. */
export function spokenTurns({ role, content, additions = [] }: Pick<ChatMessage, 'role' | 'content' | 'additions'>) {

    return [
        ...additions.map(({ text, after }) => ({ role: 'user' as const, content: text, note: after === undefined ? 'not read before the run ended' : 'added while you worked' })),
        { role, content, note: undefined },
    ].filter((turn) => turn.content.trim());
}

/**
 * Builds the agent prompt from the stored conversation, as the web client used to.
 * `restarted` means the conversation describes a model whose files are gone.
 */
export function composePrompt({
    history,
    text,
    modelName,
    restarted = false,
}: {
    history: (Pick<ChatMessage, 'role' | 'content' | 'additions'> & { status?: ChatMessageStatus })[];
    text: string;
    modelName?: string;
    restarted?: boolean;
}) {

    const recent = history
        .flatMap(spokenTurns)
        .slice(-HISTORY_TURNS)
        .map(({ role, content, note }) => role + (note ? ' (' + note + ')' : '') + ': ' + content)
        .join('\n')
        .slice(-HISTORY_CHARACTERS)
        // The cut may fall inside an emoji, and half of one is not valid text.
        .toWellFormed();

    const viewport = modelName ? 'Current CAD model: ' + modelName + '. Read the two files for its geometry.' : '';

    const last = history.findLast((message) => message.role === 'assistant');

    const interrupted = modelName && (last?.status === 'failed' || last?.status === 'cancelled');

    return [
        viewport,
        restarted && recent && RESTARTED,
        interrupted && INTERRUPTED,
        recent && 'Recent conversation:\n' + recent,
        modelName || recent ? 'Current user request: ' + text : text,
    ]
        .filter(Boolean)
        .join('\n');
}
