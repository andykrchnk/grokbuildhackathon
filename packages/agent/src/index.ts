import { AgentRequestZod, AgentEventZod, IdentifierZod, type AgentRequest, type AgentEvent } from '@repo/types';

export interface AgentProvider {
    run(request: AgentRequest): AsyncIterable<AgentEvent>;
    cancel(sessionId: string): Promise<void>;
}
function create(provider: AgentProvider) {

    return { provider };
}

export type Agent = ReturnType<typeof create>;
async function* run(agent: Agent, input: AgentRequest): AsyncGenerator<AgentEvent> {

    const request = AgentRequestZod.parse(input);

    const { experimentId, sessionId } = request;

    for await (const raw of agent.provider.run(request)) {

        const event = AgentEventZod.parse(raw);

        if (event.sessionId !== sessionId || event.experimentId !== experimentId) throw new Error('Agent event belongs to another session');
        yield event;
    }
}

function cancel(agent: Agent, sessionId: string) {

    return agent.provider.cancel(IdentifierZod.parse(sessionId));
}

export const $$agent = { create, run, cancel } as const;
export { $$grok } from './grok.ts';
export { $$grokAuth } from './grok-auth.ts';
