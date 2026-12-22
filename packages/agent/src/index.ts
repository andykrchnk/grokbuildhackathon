import { AgentRequestZod, AgentEventZod, IdentifierZod, NotImplementedError, type AgentModel, type AgentRequest, type AgentEvent } from '@repo/types';

/** What a host tool returns to the model: text, optionally with a PNG image. */
export interface HostToolResult {
    text: string;
    image?: Uint8Array;
    isError?: boolean;
    /** One line for the people watching: what came out of the call. */
    detail?: string;
}

/**
 * An engineering capability the host lends a session, such as compiling or
 * simulating the workspace. The host validates the input; the provider only
 * forwards the model's arguments and returns the result.
 */
export interface HostTool {
    name: string;
    description: string;
    inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
    /** One line for the people watching: what this call does. The input is not validated yet. */
    label?(input: unknown): string | undefined;
    run(input: unknown, signal: AbortSignal): Promise<HostToolResult>;
}

/** One question with one text answer: no tools, no files and no session. */
export interface AskInput {
    system: string;
    message: string;
    model?: string;
    /** How much the model may think; low keeps typing help fast. */
    effort?: 'low' | 'medium';
    maxTokens?: number;
    /** JSON Schema the answer must follow. */
    schema?: Record<string, unknown>;
    image?: Uint8Array;
    signal?: AbortSignal;
}

/** A failure whose message is written for the user. */
export class AgentError extends Error {}

export interface RunOptions {
    /** Text the model reads after each round of tool calls, such as notes from other agents; draining it is the caller's job. */
    inbox?(): string | undefined;
    /**
     * Called when the model has nothing left to do. Resolves with a message that gives it more,
     * keeping everything it knows, or with nothing to end the run.
     */
    standby?(signal: AbortSignal): Promise<string | undefined>;
}

export interface AgentProvider {
    /** True when run() offers host tools to the model; other providers ignore them. */
    readonly hostTools?: boolean;
    /** Models the user may pick, default first; providers without a choice leave it out. */
    readonly models?: readonly AgentModel[];
    /** Model for short text rewrites, such as enhancing a prompt; absent means the default. */
    readonly quickModel?: string;
    run(request: AgentRequest, tools?: readonly HostTool[], options?: RunOptions): AsyncIterable<AgentEvent>;
    /** Providers without it get no writing help, such as suggestions and completions. */
    ask?(input: AskInput): Promise<string>;
    cancel(sessionId: string): Promise<void>;
}
function create(provider: AgentProvider) {

    return { provider };
}

export type Agent = ReturnType<typeof create>;
async function* run(agent: Agent, input: AgentRequest, tools: readonly HostTool[] = [], options: RunOptions = {}): AsyncGenerator<AgentEvent> {

    const request = AgentRequestZod.parse(input);

    const names = new Set<string>();

    for (const tool of tools) {

        // Lowercase names never collide with the built-in Read, Write and Edit tools.
        if (!/^[a-z][a-z_]{1,39}$/.test(tool.name) || names.has(tool.name)) throw new Error('Invalid host tool ' + tool.name);
        names.add(tool.name);
    }

    const { experimentId, sessionId } = request;

    for await (const raw of agent.provider.run(request, tools, options)) {

        const event = AgentEventZod.parse(raw);

        if (event.sessionId !== sessionId || event.experimentId !== experimentId) throw new Error('Agent event belongs to another session');
        yield event;
    }
}

function cancel(agent: Agent, sessionId: string) {

    return agent.provider.cancel(IdentifierZod.parse(sessionId));
}

/** Asks one question outside any session. */
function ask({ provider }: Agent, input: AskInput) {

    if (!provider.ask) throw new NotImplementedError('Writing help');

    return provider.ask(input);
}

export const $$agent = { create, run, cancel, ask } as const;
export { $$grok } from './grok.ts';
export { $$grokAuth } from './grok-auth.ts';
export { $$claude, claudeModels } from './claude.ts';
