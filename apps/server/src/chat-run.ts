import type { ChatMessage, ChatMessageStatus, ChatToolRef, ExperimentEvent } from '@repo/types';

// Pure rules for server-stored chat: how run events become an assistant
// message, when a send is a retry, and when a stored run was interrupted.

export interface RunState {
    content: string;
    tools: ChatToolRef[];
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

    return { content: '', tools: [], status: 'streaming', afterTool: false, seen: new Set() };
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

    switch (event.type) {
        case 'agent.message': {

            if (!event.message) return { ...state, seen };

            const prefix = state.afterTool && state.content.trim() ? state.content.trimEnd() + '\n\n' : state.content;

            return { ...state, content: prefix + event.message, afterTool: false, seen };
        }

        case 'agent.tool.started':
            return { ...state, afterTool: true, tools: upsertTool(state.tools, { callId: event.callId.slice(0, 200), tool: event.tool.slice(0, 100), status: 'active' }), seen };
        case 'agent.tool.completed':
            return {
                ...state,
                tools: upsertTool(state.tools, { callId: event.callId.slice(0, 200), tool: event.tool.slice(0, 100), status: event.success ? 'complete' : 'error' }),
                seen,
            };
        case 'agent.completed':
        case 'agent.failed':
        case 'agent.cancelled':
            return { ...state, status: TERMINAL[event.type], seen };
        default:
            return { ...state, seen };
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

/** Builds the agent prompt from the stored conversation, as the web client used to. */
export function composePrompt({ history, text, modelName }: { history: Pick<ChatMessage, 'role' | 'content'>[]; text: string; modelName?: string }) {

    const recent = history
        .filter((message) => message.content.trim())
        .slice(-HISTORY_TURNS)
        .map((message) => message.role + ': ' + message.content)
        .join('\n')
        .slice(-HISTORY_CHARACTERS);

    const viewport = modelName ? 'Current CAD model: ' + modelName + '. Read the two files for its geometry.' : '';

    return [viewport, recent && 'Recent conversation:\n' + recent, modelName || recent ? 'Current user request: ' + text : text].filter(Boolean).join('\n');
}
