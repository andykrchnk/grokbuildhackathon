import {
    AgentRequestZod,
    AgentEventZod,
    IdentifierZod,
    NotImplementedError,
    type AgentEvent,
    type AgentModel,
    type AgentProblem,
    type AgentProblemCode,
    type AgentRequest,
} from '@repo/types';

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

export { AgentError } from './agent-error.ts';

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
    /** What people call it, such as Grok Build. Set where a user can connect more than one. */
    readonly name?: string;
    /** True when run() offers host tools to the model; other providers ignore them. */
    readonly hostTools?: boolean;
    /** True when every run is a program of its own on this computer. It takes memory, and run() itself ends one that stopped answering, because it hears more of it than its events show. */
    readonly ownProcess?: boolean;
    /** Models the user may pick, default first; providers without a choice leave it out. */
    readonly models?: readonly AgentModel[];
    /** Model for short text rewrites, such as enhancing a prompt; absent means the default. */
    readonly quickModel?: string;
    run(request: AgentRequest, tools?: readonly HostTool[], options?: RunOptions): AsyncIterable<AgentEvent>;
    /** Providers without it get no writing help, such as suggestions and completions. */
    ask?(input: AskInput): Promise<string>;
    /** Sends one tiny request to prove that the account and the chosen model work. Throws an AgentError with a code when they do not. */
    probe?(signal?: AbortSignal): Promise<void>;
    cancel(sessionId: string): Promise<void>;
}

/** The unprivileged system user a command line tool runs as, on a server that itself runs as root. */
export type RunAs = { uid: number; gid: number };

type Environment = Readonly<Record<string, string | undefined>>;

/** Where a command line tool is and whose sign-in it uses. */
export interface CliSetup {
    executable: string;
    /** Home folder of the person who signed the tool in. */
    loginHome: string;
    /**
     * The environment of that person, on their own computer. Only names that describe the computer
     * reach the tool, such as PATH and the proxy, never a key. A server leaves it out.
     */
    env?: Environment;
    /** The unpacked program of Grok Build that everybody on a server shares, from `$$grok.shareRuntime`. Without it, a CLI that has something to unpack puts a copy into each home. */
    runtime?: string;
    /** The owner of the home. A server that runs as root always gives it, because no tool may run as root. */
    runAs?: RunAs;
    /**
     * The home belongs to one of many people who use this server, and anybody can become one of them. A tool then
     * gets nothing that could start a program on the server, whatever its own sandbox would allow, works only with a
     * personal account, and with `runAs` the kernel refuses other programs as well.
     */
    hosted?: boolean;
}

export interface CliFindOptions {
    env: Environment;
    home: string;
    /** Folders to search, as in PATH; the PATH of `env` when left out. */
    path?: string;
    /** Folders of the system to search at the end; the usual ones when left out. */
    systemFolders?: readonly string[];
    runAs?: RunAs;
}

export interface CliRunOptions extends CliSetup {
    model?: string;
    effort?: 'low' | 'medium' | 'high';
    /** What the model switch offers, from `check`; the tool's own list when left out. */
    models?: readonly AgentModel[];
    /** The longest run. */
    timeoutMs?: number;
    /** The longest silence. */
    idleMs?: number;
    /** How long the tool may take to leave after its last event. */
    leaveMs?: number;
    /** How long the tool may work before it has asked for the tools of the host. */
    connectMs?: number;
}

/** A sign-in that waits for the user in the browser. */
export interface CliSignIn {
    url: string;
    /** The user has to type it in on that page. */
    code?: string;
    /** Takes the code that the page shows at its end. Absent for a tool that notices by itself when the user is done. */
    submit?(code: string): void;
    /** Rejects with an AgentError when the sign-in fails, and with an AbortError after `cancel`. */
    done: Promise<void>;
    cancel(): void;
}

/** An AI command line tool that is installed and signed in on the computer the server runs on. Nothing here but a run costs anything. */
export interface CliTool {
    /** Looks for the tool. A tool that cannot be used comes back as a problem. */
    find(options: CliFindOptions): Promise<{ executable?: string; loginHome: string; problem?: AgentProblem }>;
    /** Asks the tool for its version, its sign-in and its models, the default first. Throws an AgentError when it does not work. */
    check(setup: CliSetup, signal?: AbortSignal): Promise<{ version: string; signedIn: boolean; models: AgentModel[] }>;
    /** Whether the tool is signed in. Tools other than Grok Build are started for it, so do not ask at every poll. */
    status(setup: CliSetup, signal?: AbortSignal): Promise<{ signedIn: boolean }>;
    /** What to tell the user: the text of an AgentError and the terminal commands that help. */
    problem(code: AgentProblemCode, details?: { executable?: string; message?: string; loginHome?: string }): AgentProblem;
    /** A provider that runs the tool in the design folder. Its `probe` is free of charge. */
    create(options: CliRunOptions): AgentProvider;
    /** Starts the sign-in, where the app may do that. */
    login?(setup: CliSetup): Promise<CliSignIn>;
    /** Whether a sign-in lies in the home of the setup, without starting the tool: cheap enough for every look at the page, but no proof that it still works. */
    isStored?(setup: Pick<CliSetup, 'loginHome' | 'hosted'>): Promise<boolean>;
    /**
     * Proves on a server that runs as root that the tool starts for the user of the setup and that the kernel keeps it
     * from starting anything else. Needs no sign-in. Throws with the reason for the log.
     */
    prove(setup: CliSetup, signal?: AbortSignal): Promise<void>;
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
export { $$claudeCode } from './claude-code.ts';
export { $$codex } from './codex.ts';
export { $$antigravity } from './antigravity.ts';
export { $$claude, claudeModels } from './claude.ts';
export { $$openai, type OpenAiOptions } from './openai.ts';
