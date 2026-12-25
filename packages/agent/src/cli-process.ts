import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import { constants, existsSync, readdirSync, readFileSync } from 'node:fs';
import { lchown, lstat, mkdir, open, readdir } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { AgentError } from './agent-error.ts';
import { openChannel } from './channel.ts';
import { makeFolder, removeFolder, removeFolders } from './cli-folder.ts';
import { $$memory } from './cli-memory.ts';

import type { Readable, Writable } from 'node:stream';
import type { SystemUser } from './cli-barrier.ts';
import type { RunAs } from './index.ts';

// Starting a command line tool, reading what it writes and ending it with everything it started.

export type Launch = {
    executable: string;
    args: readonly string[];
    cwd: string;
    env: Record<string, string>;
    runAs?: SystemUser;
    /** What the tool reads from its stdin, such as a prompt. The arguments of a program are visible to everybody on the computer. */
    input?: string;
    /** Keeps stdin open, so that `write` can add to it until `endInput`. For a conversation, or a tool that asks for something while it runs. */
    talks?: boolean;
    /** Called when a line arrives, even while nobody reads it yet. */
    onLine?: () => void;
    /** Called for every line on stderr, where a tool can write its sign-in link. */
    onErrorLine?: (line: string) => void;
};

/**
 * How a program ended. `error`: it did not even start. `outOfMemory`: meanwhile the memory of this server was full
 * and Linux stopped a program for it. That can be one the tool started and depended on, so the tool says something else.
 */
export type Exit = { code: number | null; signal: NodeJS.Signals | null; error?: NodeJS.ErrnoException; outOfMemory?: boolean };

export type Program = {
    lines(): AsyncGenerator<string>;
    exited: Promise<Exit>;
    /** The end of what it wrote to stderr. For finding the cause only, never for the user. */
    diagnosis(): string;
    /** Notes what it has started so far. Once it is gone, nothing tells any more what belonged to it. */
    remember(): void;
    /** Adds to the stdin of a tool that `talks`. */
    write(text: string): void;
    /** Closes that stdin, which tells the tool that nothing more comes. */
    endInput(): void;
    stop(): void;
};

const DIAGNOSIS_SIZE = 8192;

// SIGTERM lets a tool end its session and its background service. A stuck one is killed.
const STOP_GRACE = 3000;

// A program that left the group could hold the output open for ever.
const DRAIN_TIME = 2000;

// The list of processes takes some milliseconds. The server waits for it, because the last chance to ask is its own end.
const LIST_TIME = 1000;

/** Names that say how the computer is set up. Everything else stays with the server, such as its keys and its database. */
const HARMLESS = /^(PATH|USER|LOGNAME|LANG|LANGUAGE|TERM|TMPDIR|TZ|SHELL|LC_\w+|XDG_\w+|SSL_CERT_(FILE|DIR)|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy|SystemRoot)$/;

type Surroundings = {
    executable: string;
    home: string;
    /** The environment of the person the tool belongs to. */
    env?: Readonly<Record<string, string | undefined>>;
    /** More names that may pass, such as the one that says where the tool keeps its own files. */
    keep?: readonly string[];
    /** Set for the tool, whatever the environment says. */
    set?: Readonly<Record<string, string>>;
    runAs?: RunAs;
    /** The tool works for a user of this server, who is not the person the environment belongs to. */
    hosted?: boolean;
};

function accountName() {

    try {

        return userInfo().username;
    } catch {

        // A container can run as a user without a name.
        return undefined;
    }
}

/** The whole environment of a tool: what a terminal of its user says about the computer, and nothing of the server. */
export function cleanEnvironment({ executable, home, env = {}, keep = [], set = {}, runAs, hosted }: Surroundings): Record<string, string> {

    const passed: Record<string, string> = {};

    for (const [name, value] of Object.entries(hosted ? {} : env)) if (value !== undefined && (HARMLESS.test(name) || keep.includes(name))) passed[name] = value;

    // The keychain of a Mac finds a sign-in by the name of the account.
    const user = passed.USER ?? (runAs || hosted ? undefined : accountName());

    // Tools that are scripts need their interpreter, which is installed next to them.
    const folders = (passed.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':');

    const folder = dirname(executable);

    return {
        ...passed,
        ...(user ? { USER: user, LOGNAME: passed.LOGNAME ?? user } : {}),
        PATH: (folders.includes(folder) ? folders : [...folders, folder]).join(':'),
        ...set,
        HOME: home,
    };
}

/** The same environment, but a proxy of the user is not asked for an address on this computer. */
export function withLoopback(env: Record<string, string>): Record<string, string> {

    if (!Object.keys(env).some((name) => /_proxy$/i.test(name))) return env;

    const direct = [env.NO_PROXY ?? env.no_proxy, '127.0.0.1'].filter(Boolean).join(',');

    return { ...env, NO_PROXY: direct, no_proxy: direct };
}

// When the memory of the server is full, Linux should stop a tool and not the server with everybody's work. Whatever
// the tool starts inherits this. A system without the setting carries on.
const EXPENDABLE = ['/bin/sh', '-c', '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"', 'sh'] as const;

/** The program and arguments to start. Bun's spawn ignores uid and gid, so the switch goes through util-linux setpriv, as for the CAD compiler. */
export function command({ executable, args, runAs }: Pick<Launch, 'executable' | 'args' | 'runAs'>, platform = process.platform): [string, ...string[]] {

    // On somebody's own computer.
    if (!runAs) return [executable, ...args];

    const switched = ['setpriv', '--reuid=' + runAs.uid, '--regid=' + runAs.gid, '--clear-groups', '--no-new-privs', ...(runAs.barrier ?? []), executable, ...args] as const;

    return platform === 'linux' ? [...EXPENDABLE, ...switched] : [...switched];
}

// A group of its own keeps Ctrl+C in the terminal from reaching a tool, so the server ends what is left.
const running = new Set<() => void>();

let watching = false;

function endWithServer(kill: () => void) {

    running.add(kill);

    if (watching) return;
    watching = true;

    const endAll = () => {

        running.forEach((end) => end());
        removeFolders();
    };

    process.once('exit', endAll);

    // A signal ends Bun without the event above.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {

        const listener = () => {

            endAll();

            // A server that listens itself closes its connections first and then ends on its own.
            if (process.listenerCount(signal) > 1) return;
            process.off(signal, listener);
            process.kill(process.pid, signal);
        };

        // The first in line, because a listener for one time is no longer counted once it was called.
        process.prependListener(signal, listener);
    }
}

/** Everything that runs on a Linux computer, as `listProcesses` gives it. */
function readProcesses() {

    return readdirSync('/proc').flatMap((id) => {

        if (!/^\d+$/.test(id)) return [];

        try {

            const stat = readFileSync('/proc/' + id + '/stat', 'latin1');

            // The name of the program comes before these, in brackets, and can hold brackets and spaces itself.
            const [, parent, group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');

            return [[id, parent, group].map(Number)];
        } catch {

            // It ended meanwhile.
            return [];
        }
    });
}

/** Everything that runs on this computer: its ID, the ID of what started it and its group. */
function listProcesses() {

    // Every Linux has these files, and the image of the server has no command ps.
    if (existsSync('/proc/self/stat')) return readProcesses();

    const { stdout } = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: LIST_TIME });

    // A system without this command has no list.
    return (stdout ?? '').split('\n').map((line) => line.trim().split(/\s+/).map(Number));
}

/**
 * The process groups of everything that a program started and that still runs. Also those that it can still make for
 * itself, because such a group has the ID of the process that makes it.
 */
function groupsBelow(program: number) {

    const processes = listProcesses();

    const below = new Set([program]);

    // The set grows while it is read, so this also finds what the children started.
    for (const parent of below) for (const [id, startedBy] of processes) if (id && startedBy === parent) below.add(id);

    return processes.flatMap(([id, , group]) => (id && group && below.has(id) ? [id, group] : []));
}

async function* nothing(): AsyncGenerator<string> {}

const ignore = () => {};

function notStarted(error: unknown): Program {

    const cause = error instanceof Error ? error : new Error('Unknown start failure');

    return {
        lines: nothing,
        exited: Promise.resolve({ code: null, signal: null, error: cause }),
        diagnosis: () => '',
        remember: ignore,
        write: ignore,
        endInput: ignore,
        stop: ignore,
    };
}

export function start(launch: Launch): Program {

    const [file, ...args] = command(launch);

    let child: ChildProcessByStdio<Writable | null, Readable, Readable>;

    const killsBefore = $$memory.kills();

    try {

        const options = { cwd: launch.cwd, env: launch.env, detached: true };

        child =
            launch.input === undefined && !launch.talks
                ? spawn(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
                : spawn(file, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {

        // Some start failures, such as a program for another processor, are thrown and not sent as an event.
        return notStarted(error);
    }

    const { promise: exited, resolve } = Promise.withResolvers<Exit>();

    const reader = createInterface({ input: child.stdout });

    const output = openChannel<string>();

    let finished = false;

    let diagnosis = '';

    let ending: ReturnType<typeof setTimeout> | undefined;

    /** Groups that what it started made for itself, or can still make. */
    const others = new Set<number>();

    // A tool can start a background service, so every signal goes to a whole group.
    function send(signal: NodeJS.Signals, group = child.pid) {

        if (group === undefined) return;

        try {

            process.kill(-group, signal);
        } catch {

            // The group is gone already.
        }
    }

    // Codex starts every command in a session of its own, which a signal to its group does not reach.
    function remember() {

        if (child.pid === undefined || finished) return;

        for (const group of groupsBelow(child.pid)) if (group !== child.pid) others.add(group);
    }

    // The list is already old when the signal after it is sent. What the tool starts in between, in a session of its
    // own, would be in neither of them, so it stands still from before the list until it has the signal.
    function freeze() {

        send('SIGSTOP');
        remember();
    }

    function kill() {

        send('SIGKILL');
        others.forEach((group) => send('SIGKILL', group));
        others.clear();
    }

    function killAll() {

        freeze();
        kill();
    }

    function finish(exit: Exit) {

        finished = true;
        clearTimeout(ending);
        running.delete(killAll);
        reader.close();
        resolve($$memory.kills() > killsBefore ? { ...exit, outOfMemory: true } : exit);
    }

    endWithServer(killAll);

    reader.on('line', (line) => {

        output.push(line);
        launch.onLine?.();
    });

    reader.on('close', output.close);

    child.stderr.setEncoding('utf8').on('data', (text: string) => {

        diagnosis = (diagnosis + text).slice(-DIAGNOSIS_SIZE);
    });

    if (launch.onErrorLine) createInterface({ input: child.stderr }).on('line', launch.onErrorLine);

    child.once('error', (error) => finish({ code: null, signal: null, error }));

    // A tool that ends early closes its stdin. Why it ended is what counts.
    child.stdin?.on('error', () => {});

    if (launch.input !== undefined) child.stdin?.write(launch.input);

    if (!launch.talks) child.stdin?.end();

    child.once('exit', (code, signal) => {

        // Nothing of a finished run may stay behind, and leftovers would keep the output open.
        kill();
        child.stdin?.destroy();
        clearTimeout(ending);
        ending = setTimeout(() => finish({ code, signal }), DRAIN_TIME);
        child.once('close', () => finish({ code, signal }));
    });

    function write(text: string) {

        if (child.stdin?.writable) child.stdin.write(text);
    }

    function stop() {

        if (finished || ending) return;
        freeze();
        send('SIGTERM');

        // Something can have left the group right before it stood still.
        for (const group of [child.pid, ...others]) send('SIGCONT', group);
        ending = setTimeout(killAll, STOP_GRACE);
    }

    return {
        lines: output.read,
        exited,
        diagnosis: () => diagnosis,
        remember,
        write,
        endInput: () => void child.stdin?.end(),
        stop,
    };
}

const MAX_OUTPUT = 200_000;

/** Runs a short command to its end, in an empty folder. `late`: it took too long and was stopped. */
export async function capture(launch: Omit<Launch, 'cwd'>, timeoutMs: number, signal?: AbortSignal) {

    signal?.throwIfAborted();

    const cwd = await makeFolder('cli');

    let program: Program | undefined;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => program?.stop();

    signal?.addEventListener('abort', stop, { once: true });

    try {

        if (launch.runAs) await give(cwd, launch.runAs);

        signal?.throwIfAborted();
        program = start({ ...launch, cwd });

        let late = false;

        timer = setTimeout(() => {

            late = true;
            stop();
        }, timeoutMs);

        let output = '';

        for await (const line of program.lines()) if (output.length < MAX_OUTPUT) output += line + '\n';

        const exit = await program.exited;

        signal?.throwIfAborted();

        return { exit, output, diagnosis: program.diagnosis(), late };
    } finally {

        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        await removeFolder(cwd);
    }
}

/** A file can disappear while a folder is handed over, because others may still work in it. */
function ignoreMissing(error: NodeJS.ErrnoException) {

    if (error.code !== 'ENOENT') throw error;
}

/** Hands a folder and everything in it to another user. Links are changed themselves and never followed. */
export async function give(folder: string, user: RunAs) {

    await lchown(folder, user.uid, user.gid);

    for (const entry of await readdir(folder, { withFileTypes: true })) {

        const path = join(folder, entry.name);

        await (entry.isDirectory() ? give(path, user) : lchown(path, user.uid, user.gid)).catch(ignoreMissing);
    }
}

/** Who works in a folder right now, one entry for each run. The agents of a team share one. */
const guests = new Map<string, RunAs[]>();

/** The last change of each folder. Two at the same time would leave a mixture of both. */
const changes = new Map<string, Promise<void>>();

/** The folders that two users can enter. */
const shared = new Set<string>();

const isSame = (one: RunAs, other: RunAs) => one.uid === other.uid && one.gid === other.gid;

/** Sets who may enter a folder. Never through a link that a tool could have left in its place. */
async function allow(folder: string, mode: number) {

    const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);

    try {

        await handle.chmod(mode);
    } finally {

        await handle.close();
    }
}

/** Makes the folder belong to those who work in it now. */
async function settle(folder: string) {

    const host = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

    const [owner = host, ...others] = guests.get(folder) ?? [];

    // `lend` lets no third one in.
    const second = others.find((user) => !isSame(user, owner));

    // Whoever stays keeps access at every moment: the group comes before the way in, and the owner before it closes.
    await give(folder, { uid: owner.uid, gid: (second ?? owner).gid });

    if (second && !shared.has(folder)) {

        await allow(folder, 0o770);
        shared.add(folder);
    } else if (!second && shared.delete(folder)) await allow(folder, 0o700);
}

/** One after the other, each with the users of the moment it starts. */
async function settleInTurn(folder: string) {

    const change = (changes.get(folder) ?? Promise.resolve()).catch(() => {}).then(() => settle(folder));

    changes.set(folder, change);

    try {

        await change;
    } finally {

        if (changes.get(folder) === change) changes.delete(folder);
    }
}

/** Hands the folder of a run to the user of the tool, until `takeBack`. */
export async function lend(folder: string, user: RunAs) {

    const users = guests.get(folder) ?? [];

    const others = users.filter((guest) => !isSame(guest, user));

    // Two tools of one team are two system users. A file has room for one more than its owner, which is its group.
    // Whoever comes third never gets into the list, so the two in it are not disturbed and another AI can take its task.
    if (others.length === users.length && others.some((guest) => !isSame(guest, others[0]!)))
        throw new AgentError('Only two different sign-ins of command line tools can work on one design at a time.');

    guests.set(folder, [...users, user]);
    await settleInTurn(folder);
}

/** Once the last run of this user is done, the folder is out of its reach again. After the last of all it belongs to the host. */
export async function takeBack(folder: string, user: RunAs) {

    const users = guests.get(folder) ?? [];

    const place = users.findIndex((guest) => isSame(guest, user));

    const left = users.filter((_, index) => index !== place);

    if (left.length) guests.set(folder, left);
    else guests.delete(folder);

    await settleInTurn(folder);
}

/** Makes sure that a tool can keep its sign-in in the given folder of a home. */
export async function prepareFolder(folder: string, runAs?: RunAs) {

    const created = await mkdir(folder, { recursive: true, mode: 0o700 });

    if (!runAs) return;

    // An operator who signed in as root leaves files that the unprivileged user cannot read.
    if (created) return void (await give(created, runAs));

    const info = await lstat(folder);

    // A link in its place could lead to the sign-in of somebody else.
    if (!info.isDirectory()) throw new Error('The folder of the sign-in is not a real folder');

    if (info.uid !== runAs.uid) await give(folder, runAs);
}
