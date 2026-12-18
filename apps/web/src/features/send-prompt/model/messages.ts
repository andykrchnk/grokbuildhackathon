import type { ChatMessage } from '@repo/types';

import { resultForIteration } from './results.ts';

import type { ChatTurn } from './turns.ts';

// Server chat history → the turns the agent panel renders. Messages arrive
// ordered by `seq`; sorting again keeps a reordered response harmless.

export function toTurn(message: ChatMessage): ChatTurn {

    return {
        id: message.id,
        role: message.role,
        text: message.content,
        tools: message.tools.map(({ callId, tool, status, files, command }) => ({
            callId,
            tool,
            status,
            ...(files ? { files } : {}),
            ...(command ? { command } : {}),
        })),
        ...(message.iterationIndex === undefined ? {} : { result: resultForIteration(message.iterationIndex) }),
        status: message.status,
    };
}

export function toTurns(messages: readonly ChatMessage[]) {

    const unique = new Map(messages.map((message) => [message.id, message]));

    return [...unique.values()].sort((a, b) => a.seq - b.seq).map(toTurn);
}

/** Whether the stored conversation ends in a run the server still reports as live. */
export function liveTail(messages: readonly ChatMessage[]) {

    const last = [...messages].sort((a, b) => a.seq - b.seq).at(-1);

    return last?.role === 'assistant' && (last.status === 'pending' || last.status === 'streaming') ? last : undefined;
}

/**
 * Server turns win; details only the live stream saw (tool arguments, the
 * result card it built) survive on turns with the same id.
 */
export function mergeTurns(server: ChatTurn[], local: ChatTurn[]) {

    const byId = new Map(local.map((turn) => [turn.id, turn]));

    return server.map((turn) => {

        const seen = byId.get(turn.id);

        if (!seen) return turn;

        const tools = turn.tools.map((step) => ({ ...seen.tools.find((item) => item.callId === step.callId), ...step }));

        const result = turn.result && seen.result?.iterationIndex !== turn.result.iterationIndex ? turn.result : seen.result;

        return { ...turn, tools, result };
    });
}
