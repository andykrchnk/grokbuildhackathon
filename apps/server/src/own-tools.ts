import type { CliSetup, RunAs } from '@repo/agent';
import type { AgentModel, AgentProblem } from '@repo/types';

import { OWN_TOOLS, TOOLS, type OwnToolId } from './cli-tools.ts';
import { explain, NOT_OFFERED, onServer, problem } from './connection-problems.ts';
import { traceFiles } from './grok-host.ts';
import { optionOf } from './provider-options.ts';

// Claude Code, Codex and Antigravity of the person who runs TendonAI: where each one is and whether it
// can work right now. They sign in with the tool itself, so nothing here starts a sign-in or looks
// at one: the tool is asked, and only its yes or no counts.

/** How a tool stands. Without a problem a run can start. */
export interface ToolState {
    setup?: CliSetup;
    /** What the user can choose from. */
    models: AgentModel[];
    problem?: AgentProblem;
    /** The tool has not answered yet, so nothing is known about it. */
    pending?: boolean;
}

export interface LookOptions {
    /** How old an answer without a problem may be; 0 asks the tool now. */
    maxAgeMs?: number;
    /** How long to wait for the tool before the last answer has to do. */
    waitMs?: number;
}

export interface OwnTools {
    /** The tools a user may use here. */
    offeredTo(user: string): readonly OwnToolId[];
    /** How a tool stands for a user. Never rejects. */
    look(user: string, id: OwnToolId, options?: LookOptions): Promise<ToolState>;
    /** Makes the next look a new one, after a run met something else than the last look. */
    doubt(id: OwnToolId): void;
}

export interface OwnToolsOptions {
    ids?: readonly OwnToolId[];
    /** The only account that may use them. Left out on the person's own computer, where there is nobody else. */
    owner?: string;
    /** The home folder of the person who signed the tools in. */
    home: string;
    /** The environment of that person, on their own computer. A server must leave it out. */
    env?: Readonly<Record<string, string | undefined>>;
    /** The owner of the home, for a server that runs as root. */
    runAs?: RunAs;
    systemFolders?: readonly string[];
}

/** Long enough for one page load, short enough that a finished sign-in shows up. */
const RECENT_MS = 5000;

/** Each look starts programs, and somebody works on this computer. */
const LOOKS_AT_ONCE = 2;

/** Lets only so many of them work at once. The others wait. */
function atMost(count: number) {

    let free = count;

    const waiting: (() => void)[] = [];

    return async function inTurn<T>(work: () => Promise<T>) {

        if (free) free--;
        else await new Promise<void>((next) => waiting.push(next));

        try {

            return await work();
        } finally {

            const next = waiting.shift();

            if (next) next();
            else free++;
        }
    };
}

const traceOf = ({ setup }: ToolState) => traceFiles(setup ? [setup.executable] : []);

export function createOwnTools({ ids = OWN_TOOLS, owner, home, env, runAs, systemFolders }: OwnToolsOptions): OwnTools {

    const hosted = owner !== undefined;

    const known = new Map<OwnToolId, { at: number; trace: string; state: ToolState }>();

    const looking = new Map<OwnToolId, Promise<ToolState>>();

    const inTurn = atMost(LOOKS_AT_ONCE);

    function offeredTo(user: string) {

        return !hosted || user === owner ? ids : [];
    }

    /** What is wrong with a tool, in words that fit where it runs. */
    function shown(id: OwnToolId, reason: AgentProblem): AgentProblem {

        if (!hosted) return reason;

        // Asked for anew without the setup, so the commands name no path.
        const { detail, ...rest } = onServer(id, TOOLS[id].problem(reason.code, { message: reason.detail }));

        return { ...rest, detail: detail.replace(/the computer it runs on|this computer/, 'this server') };
    }

    function signedOut(id: OwnToolId, setup: CliSetup): AgentProblem {

        if (!hosted) return TOOLS[id].problem('not_signed_in', setup);

        return {
            ...onServer(id, TOOLS[id].problem('not_signed_in')),
            detail: optionOf(id).name + ' is not signed in on this server. Sign in there in a terminal, then check again.',
        };
    }

    /** Why a tool gave no answer. The words of @repo/agent for a silent tool speak of a run, and here none was started. */
    function unanswered(id: OwnToolId, error: unknown, setup: CliSetup | undefined): AgentProblem {

        const reason = explain(error, { option: optionOf(id), setup });

        const { name } = optionOf(id);

        return reason.code === 'timed_out'
            ? problem('timed_out', name + ' did not say in time whether it is signed in. Check again in a moment.', { title: name + ' does not answer' })
            : shown(id, reason);
    }

    async function inspect(id: OwnToolId): Promise<{ trace: string; state: ToolState }> {

        const tool = TOOLS[id];

        let setup: CliSetup | undefined;

        let trace = await traceOf({ models: [] });

        try {

            const { executable, loginHome, problem: missing } = await tool.find({ env: env ?? {}, home, runAs, systemFolders });

            if (!executable || missing) return { trace, state: { models: [], problem: shown(id, missing ?? tool.problem('cli_missing')) } };

            setup = { executable, loginHome, ...(env && { env }), ...(runAs && { runAs }) };
            // Before the questions, so that an update in the middle of them is noticed.
            trace = await traceFiles([executable]);

            const { signedIn, models } = await tool.check(setup);

            return { trace, state: signedIn ? { setup, models } : { setup, models: [], problem: signedOut(id, setup) } };
        } catch (error) {

            return { trace, state: { setup, models: [], problem: unanswered(id, error, setup) } };
        }
    }

    function unknown(id: OwnToolId): ToolState {

        return {
            models: [],
            pending: true,
            problem: problem('timed_out', optionOf(id).name + ' has not answered yet. Check again in a moment.', { title: 'Still checking ' + optionOf(id).name }),
        };
    }

    /** Asks the tool. Whoever asks meanwhile gets the same answer. */
    function ask(id: OwnToolId) {

        let current = looking.get(id);

        if (!current) {

            current = inTurn(() => inspect(id))
                .then(({ trace, state }) => {

                    known.set(id, { at: Date.now(), trace, state });

                    return state;
                })
                .finally(() => looking.delete(id));
            looking.set(id, current);
        }

        return current;
    }

    return {
        offeredTo,
        async look(user, id, { maxAgeMs = RECENT_MS, waitMs } = {}) {

            // The callers offer only what a user may use. This is the wall behind them.
            if (!offeredTo(user).includes(id)) return { models: [], problem: NOT_OFFERED };

            const last = known.get(id);

            // What was wrong may be put right in a terminal at any moment.
            const limit = last?.state.problem ? Math.min(maxAgeMs, RECENT_MS) : maxAgeMs;

            // Another version has to prove itself again, however short ago the last look was.
            if (last && Date.now() - last.at < limit && last.trace === (await traceOf(last.state))) return last.state;

            const answer = ask(id);

            return waitMs === undefined ? answer : Promise.race([answer, Bun.sleep(waitMs).then(() => last?.state ?? unknown(id))]);
        },
        doubt: (id) => void known.delete(id),
    };
}
