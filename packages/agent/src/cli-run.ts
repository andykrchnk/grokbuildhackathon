import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { makeFolder, removeFolder } from './cli-folder.ts';
import { minutes, type CliProblems } from './cli-problems.ts';
import { give, start, type Program } from './cli-process.ts';

import type { AgentError } from './agent-error.ts';
import type { AgentProvider, RunAs } from './index.ts';

// One run of a command line tool in the design folder: from the prompt to the reason it ended.

type Base = Pick<AgentEvent, 'sessionId' | 'experimentId' | 'eventId' | 'timestamp'>;

type Without<Event, Key extends PropertyKey> = Event extends unknown ? Omit<Event, Key> : never;

/** An event for the people watching, without what every event of the session carries. */
export type Shown = Without<AgentEvent, keyof Base>;

/** One JSON line of a tool. Nothing in it is checked yet. */
export type CliEvent = Readonly<Record<string, unknown>>;

/** How a tool says that its answer ended. `failed`: it gave no reason that is known, so its stderr is asked. */
export type Ending = 'complete' | 'failed' | AgentError;

/** Understands the events of one run. */
export interface Reader {
    /** What people see of an event. Never reasoning, raw tool arguments, outputs or the texts of errors. */
    read(event: CliEvent): Iterable<Shown>;
    /** The last message, whole and without what was said before it. For the roles whose answer a program reads. */
    answer(): string | undefined;
    /** How the answer ended; undefined while the tool still works on it. `left`: the tool is gone, so nothing more comes. */
    ending(left?: boolean): Ending | undefined;
}

/** What a tool gets to work on. */
export type Job = {
    request: AgentRequest;
    /** Real path of the design folder. */
    cwd: string;
    /** A private folder that is gone after the run. */
    scratch: string;
    model?: string;
};

/** The program to start for a job. */
export type Start = {
    args: readonly string[];
    /** What it reads from stdin. */
    input?: string;
    /** Where it starts, when that must not be the design folder. */
    folder?: string;
    env: Record<string, string>;
};

export type Limits = {
    /** The longest run. */
    timeoutMs?: number;
    /** The longest silence. */
    idleMs?: number;
    /** How long the tool may take to leave after its last event. */
    leaveMs?: number;
};

type RunnerOptions = {
    executable: string;
    problems: Pick<CliProblems, 'names' | 'fail' | 'startFailure' | 'crash'>;
    /** The failure behind a text on stderr. */
    explain(text: string, model: string | undefined): AgentError | undefined;
    /** The program to start for a job. The prompt goes through `input` or a file in the private folder, because everybody on the computer can read arguments. */
    launch(job: Job): Promise<Start> | Start;
    reader(job: Job): Reader;
    model?: string;
    runAs?: RunAs;
    /** Makes the home ready for the other user. */
    prepare?(runAs: RunAs): Promise<void>;
} & Limits;

// Grok Build and Claude Code write a line for every piece of an answer, so silence means that they are
// stuck. They give a silent model 5 minutes themselves and then say why they stopped, so this limit
// comes a little later. A tool that says nothing while the model thinks has a longer one of its own.
const IDLE_TIME = 6 * 60_000;

// Only stops a run that goes on for ever. The turn limit normally ends it long before.
const TOTAL_TIME = 30 * 60_000;

// After its last event a tool needs a moment to leave. The answer is complete by then.
const LEAVE_TIME = 15_000;

/** Roles whose answer a program reads, mostly as JSON. Whatever the model says before it would only be in the way. */
const READ_BY_PROGRAM: ReadonlySet<AgentRequest['role']> = new Set(['planner', 'reviewer', 'observer', 'repair'] as const);

/** One event of a tool. Nothing for notices and warnings between the events. */
function parseEvent(line: string): CliEvent | undefined {

    if (!line.trimStart().startsWith('{')) return undefined;

    try {

        const event = JSON.parse(line) as CliEvent;

        // Tools name the kind of an event in one of these ways.
        return typeof event.type === 'string' || typeof event.event === 'string' ? event : undefined;
    } catch {

        return undefined;
    }
}

/** The rules of a session, for a tool that works with its own file tools and full paths. */
export function sessionRules({ role, instructions, visualReview }: AgentRequest, cwd: string) {

    if (role === 'observer') return instructions + ' Read ' + join(cwd, 'preview.png') + ' first.';

    if (role) return instructions;

    return (
        instructions +
        (visualReview
            ? ' First use Read on ' + join(cwd, 'preview.png') + ' to see the rendered design. Only edit '
            : ' Use the built-in write tool directly for edits. Use the requested sketch files if instructed. Final source files are ') +
        join(cwd, 'design.ts') +
        ' and ' +
        join(cwd, 'assembly.json') +
        '.'
    );
}

/** The part of a provider that runs a tool and can stop it. */
export function createRunner({
    executable,
    problems: { names, fail, startFailure, crash },
    explain,
    launch,
    reader: createReader,
    model,
    runAs,
    prepare,
    timeoutMs = TOTAL_TIME,
    idleMs = IDLE_TIME,
    leaveMs = LEAVE_TIME,
}: RunnerOptions): Pick<AgentProvider, 'run' | 'cancel'> {

    const active = new Map<string, AbortController>();

    async function* run(request: AgentRequest): AsyncGenerator<AgentEvent> {

        const { sessionId, experimentId, workspace } = request;

        if (active.has(sessionId)) throw new Error('Duplicate ' + names.service + ' session');

        const controller = new AbortController();

        const { signal } = controller;

        active.set(sessionId, controller);

        const base = (): Base => ({ sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        const chosen = request.model ?? model;

        let scratch: string | undefined;

        let program: Program | undefined;

        let lent: string | undefined;

        const timers = new Set<ReturnType<typeof setTimeout>>();

        try {

            scratch = await makeFolder(names.command + '-home');

            const cwd = await realpath(workspace);

            const job: Job = { request, cwd, scratch, model: chosen };

            const { args, env, input, folder = cwd } = await launch(job);

            if (runAs) {

                await prepare?.(runAs);
                await give(scratch, runAs);
                lent = cwd;
                await give(cwd, runAs);
            }

            signal.throwIfAborted();

            // What ended the run before the tool did: a time limit, or the end of a complete answer.
            let limit: AgentError | undefined;

            let left = false;

            let idle: ReturnType<typeof setTimeout> | undefined;

            const after = (ms: number, action: () => void) => {

                const timer = setTimeout(action, ms);

                timers.add(timer);

                return timer;
            };

            const expire = (error: AgentError) => {

                limit ??= error;
                program?.stop();
            };

            const listen = () => {

                clearTimeout(idle);

                if (idle) timers.delete(idle);
                idle = after(idleMs, () => expire(fail('silent')));
            };

            program = start({ executable, args, cwd: folder, env, input, runAs, onLine: listen });

            signal.addEventListener('abort', program.stop, { once: true });
            listen();
            after(timeoutMs, () => expire(fail('slowRun', minutes(timeoutMs))));

            const reader = createReader(job);

            const isRead = READ_BY_PROGRAM.has(request.role);

            let output = false;

            let heard = false;

            let leaving = false;

            const close = () => {

                left = true;
                program?.stop();
            };

            yield { ...base(), type: 'agent.started' };

            for await (const line of program.lines()) {

                signal.throwIfAborted();

                if (limit) break;

                output ||= line.trim() !== '';

                const event = parseEvent(line);

                if (!event) continue;
                heard = true;

                for (const shown of reader.read(event)) if (!isRead || shown.type !== 'agent.message') yield { ...shown, ...base() };

                if (leaving || !reader.ending()) continue;
                leaving = true;
                program.remember();
                after(leaveMs, close);
            }

            const exit = await program.exited;

            signal.throwIfAborted();

            const ending = reader.ending(true);

            // The answer is complete. How the tool left after it does not matter when it had to be told to leave.
            if (ending === 'complete' && (left || limit || exit.code === 0)) {

                const message = isRead ? reader.answer() : undefined;

                if (message) yield { ...base(), type: 'agent.message', message };

                return;
            }

            if (limit) throw limit;

            const diagnosis = program.diagnosis();

            const failure = startFailure({ exit, diagnosis, heard: output, switched: Boolean(runAs) });

            if (exit.error || (failure && !heard)) throw failure;

            if (ending === 'failed') throw explain(diagnosis, chosen) ?? (exit.outOfMemory ? crash(exit) : fail('failed'));

            if (ending && ending !== 'complete') throw ending;

            const known = exit.code === 0 ? undefined : (explain(diagnosis, chosen) ?? failure ?? crash(exit));

            throw known ?? fail(output && !heard ? 'unreadable' : 'noAnswer');
        } finally {

            timers.forEach(clearTimeout);

            if (program) {

                signal.removeEventListener('abort', program.stop);
                program.stop();
                await program.exited;
            }

            active.delete(sessionId);

            // The host owns the design again, out of reach of other runs of the same user.
            if (lent) await give(lent, { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }).catch(() => {});

            if (scratch) await removeFolder(scratch);
        }
    }

    async function cancel(sessionId: string) {

        active.get(sessionId)?.abort();
    }

    return { run, cancel };
}
