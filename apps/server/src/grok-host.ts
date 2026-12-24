import { execFile } from 'node:child_process';
import { chmod, chown, lstat, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { $$grok, AgentError } from '@repo/agent';
import type { AgentProblem } from '@repo/types';

import { TOOLS, USER_TOOLS, type HomeToolId, type UserToolId } from './cli-tools.ts';
import { problem } from './connection-problems.ts';
import { MAX_TOOL_FOLDERS, TOOL_FOLDER_IDLE_MS } from './limits.ts';
import { optionOf } from './provider-options.ts';
import { isAlmostFull, type Space, spaceOf } from './room.ts';

// Where the Grok Build CLI of a user is, whose sign-in it uses and which system user runs it. A server whose
// operator set USER_TOOLS keeps Claude Code and Codex in the same way, each in folders of its own.

type Env = Readonly<Record<string, string | undefined>>;

/** What is special about each tool with a home folder for every user. `setting`: where its program is. */
const HOMES: Readonly<Record<HomeToolId, { setting: string; key: string; signIn: readonly [folder: string, file: string] }>> = {
    'grok-build': { setting: 'GROK_BIN', key: 'a Grok API key', signIn: ['.grok', 'auth.json'] },
    'claude-code': { setting: 'CLAUDE_BIN', key: 'an Anthropic API key', signIn: ['.claude', '.credentials.json'] },
    codex: { setting: 'CODEX_BIN', key: 'an OpenAI API key', signIn: ['.codex', 'auth.json'] },
};

export interface GrokSetup {
    executable: string;
    loginHome: string;
    /** The large program of the CLI that everybody on a server shares; absent where each home gets a copy of its own. */
    runtime?: string;
    /** The system user the CLI runs as; absent means the one of this server. */
    runAs?: { uid: number; gid: number };
    /** One of many people signed in there, so the tool gets nothing that could start a program. */
    hosted?: boolean;
}

export interface FindOptions {
    /** Grok Build when left out. */
    tool?: HomeToolId;
    /** Makes what a run or a sign-in needs. */
    prepare?: boolean;
    /** Refuses to do that while the accounts of this server fill it up already. */
    limited?: boolean;
}

export interface GrokHost {
    /** Claude Code and Codex, where every user can sign in to them as to Grok Build. Absent without USER_TOOLS. */
    userTools?: {
        ids: readonly UserToolId[];
        /**
         * Erases everything but the sign-in in the home of a user, unless a run still works there. A model can write any
         * file in it, and no later run may load one. Rejects when something is left.
         */
        clean(owner: string, tool: UserToolId, isRunning?: () => boolean): Promise<void>;
    };
    /** The setup of one user, or why there is none. */
    find(owner: string, options?: FindOptions): Promise<GrokSetup | { problem: AgentProblem }>;
    /** Forgets the sign-in of a user, where this server keeps it. `forever`: the user is gone too, so nothing may name them any more. Can be repeated. */
    forget(owner: string, options?: { tool?: HomeToolId; forever?: boolean }): Promise<void>;
    /**
     * Erases the conversations that the CLI keeps of the runs of a user, unless one of them still works. Absent on
     * the person's own computer, where the CLI is theirs and so is what it keeps.
     */
    forgetChats?(owner: string, isRunning: () => boolean): Promise<void>;
    /**
     * Erases what nobody needs any more in the folders of everybody who is not busy: conversations, copies of the
     * program that is shared by now, and everything of accounts that nobody used for a long time. Never rejects.
     * Absent where there are no accounts.
     */
    tidy?(isBusy: (owner: string, tool: HomeToolId) => boolean): Promise<void>;
}

/** Names the reason for the log. The text of a file error would name the folder, and with it the user. */
export function reasonOf(error: unknown) {

    if (!(error instanceof Error)) return 'unknown error';

    return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
}

/** Changes when one of the files is replaced. */
export async function traceFiles(paths: readonly string[]) {

    const files = await Promise.all(
        paths.map((path) =>
            stat(path).then(
                ({ ino, ctimeMs }) => [path, ino, ctimeMs],
                () => [path],
            ),
        ),
    );

    return JSON.stringify(files);
}

export const programSetting = (tool: HomeToolId) => HOMES[tool].setting;

/** Changes when the CLI is replaced or somebody signs in again. What a run met before then says nothing any more. */
export function traceSignIn(tool: HomeToolId, { executable, loginHome }: GrokSetup) {

    return traceFiles([executable, join(loginHome, ...HOMES[tool].signIn)]);
}

/** Long enough for one page load, short enough that a CLI installed a moment ago shows up. */
const LOOK_AGAIN_MS = 3000;

/** The CLI of the person at this computer, with the sign-in they already use in the terminal. */
export function createComputerGrok({ env, home }: { env: Env; home: string }): GrokHost {

    let known: { at: number; setup: Promise<GrokSetup | { problem: AgentProblem }> } | undefined;

    async function look() {

        const { executable, loginHome, problem: missing } = await $$grok.find({ env, home });

        return executable && !missing ? { executable, loginHome } : { problem: missing ?? $$grok.problem('cli_missing', {}) };
    }

    return {
        find() {

            if (!known || Date.now() - known.at > LOOK_AGAIN_MS) {

                const setup = look();

                setup.catch(() => (known = undefined));
                known = { at: Date.now(), setup };
            }

            return known.setup;
        },
        // The sign-in belongs to the CLI and is used in the terminal too.
        async forget() {},
    };
}

const TRY_IT = 'https://github.com/andykrchnk/grokbuildhackathon#try-it';

const nameOf = (tool: HomeToolId) => optionOf(tool).name;

const unavailable = (tool: HomeToolId) =>
    problem('cli_missing', 'Use ' + HOMES[tool].key + ' here, or run TendonAI on your own computer, where it works with your own ' + nameOf(tool) + '.', {
        title: nameOf(tool) + ' is not set up on this server',
        docsUrl: TRY_IT,
    });

const full = (tool: HomeToolId) =>
    problem('not_allowed', 'Use ' + HOMES[tool].key + ' or another provider, or try again in a few days.', {
        title: 'This server has no room for another ' + nameOf(tool) + ' sign-in',
    });

/** What only root can do. Tests bring their own. */
const SYSTEM = {
    run: promisify(execFile),
    own: (path: string, uid: number) => chown(path, uid, uid),
    /** The system user a folder belongs to; undefined when there is no such folder. */
    ownerOf: (path: string) =>
        lstat(path).then(
            (info) => (info.isDirectory() ? info.uid : 0),
            () => undefined,
        ),
    share: $$grok.shareRuntime,
    /** Proves that the kernel keeps a tool from starting other programs, whatever settings the organization of a user sends. */
    confine: (tool: HomeToolId, setup: GrokSetup) => TOOLS[tool].prove(setup),
};

/** How many numbers of system users belong to the homes of a server, counted from GROK_UID_BASE. */
export const GROK_UIDS = 10_000;

export interface ShareGrokOptions {
    executable: string;
    firstUid: number;
    share?: typeof SYSTEM.share;
}

/** How the users of a server get the large program of the CLI. */
type Program = {
    /** The one that everybody shares; absent when there is none to share. */
    runtime?: string;
    /** Whether each home gets a copy of its own, which takes room on the volume. */
    isCopied: boolean;
};

/**
 * Unpacks the large program of the CLI once for all users of a server that runs as root, outside the volume with
 * their folders. When that does not work, each home gets a copy of its own. The log says which of both it is. Never rejects.
 */
export async function shareGrok({ executable, firstUid, share = SYSTEM.share }: ShareGrokOptions, signal?: AbortSignal): Promise<Program> {

    // The last ones of these numbers, so nobody who uses this server is one of the two.
    const systemUser = (place: number) => ({ uid: firstUid + GROK_UIDS - place, gid: firstUid + GROK_UIDS - place });

    try {

        const runtime = await share({ executable, runAs: systemUser(1), tryAs: systemUser(2) }, signal);

        console.log(runtime ? 'All users share one unpacked copy of Grok Build.' : 'Grok Build is a single program here, so no user gets a copy of it.');

        return { runtime, isCopied: false };
    } catch (error) {

        const reason = signal?.aborted ? 'it took too long' : error instanceof Error ? error.message : 'unknown error';

        console.error('Users cannot share one unpacked copy of Grok Build, so each of them gets a copy of about 350 MB on the volume: ' + reason + '.');

        return { isCopied: true };
    }
}

// Exits with an error unless it runs as the given user, who can neither read the environment
// of the server nor become somebody else, and can start the CLI.
const CHECK_USER = 'test "$(id -u)" = "$1" || exit 11; if cat "/proc/$2/environ" >/dev/null 2>&1; then exit 12; fi; cd "$HOME" || exit 13; exec "$3" --version';

const REASONS: Record<number, string> = {
    11: 'the system user could not be changed',
    12: 'the environment of the server would be readable',
    13: 'the home folder cannot be opened by its system user; it and every folder above it need the x permission',
};

/** What Claude Code and Codex get besides their home, as in a run. */
const USER_TOOL_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', DISABLE_AUTOUPDATER: '1' };

/** Starts a program once, as the user and in the home it will run with. Throws with the reason for the log. */
export async function startAs(command: string, home: string, user: GrokSetup['runAs'], run = SYSTEM.run, env: Record<string, string> = {}) {

    const options = { env: { HOME: home, PATH: '/usr/bin:/bin', GROK_DISABLE_AUTOUPDATER: '1', ...env }, timeout: 20_000 };

    try {

        const { stdout } = user
            ? await run(
                  'setpriv',
                  ['--reuid=' + user.uid, '--regid=' + user.gid, '--clear-groups', '--no-new-privs', 'sh', '-c', CHECK_USER, 'sh', String(user.uid), String(process.pid), command],
                  options,
              )
            : await run(command, ['--version'], options);

        return stdout.trim().split('\n')[0]?.slice(0, 100);
    } catch (error) {

        const code = error instanceof Error && 'code' in error ? error.code : undefined;

        throw new Error(
            typeof code === 'number' ? (REASONS[code] ?? 'the CLI ended with code ' + code) : code === 'ENOENT' ? 'setpriv or the CLI is missing' : 'the CLI did not start',
            { cause: error },
        );
    }
}

/** How long a server without a working CLI waits before it looks again. */
const RETRY_MS = 5 * 60_000;

export interface ServerGrok extends GrokHost {
    /**
     * The system user for the CLI that the operator set up for everybody; undefined on a server
     * that need not separate it. Throws with the reason for the operator when there can be none.
     */
    operatorUser(loginHome?: string): Promise<GrokSetup['runAs']>;
    /** The large program that everybody shares, also for the CLI of the operator; undefined where there is none to share. */
    runtime(): Promise<string | undefined>;
}

export interface ServerGrokOptions {
    /** GROK_BIN. */
    executable: string | undefined;
    /** The tools of USER_TOOLS, each with its CLAUDE_BIN or CODEX_BIN. */
    userTools?: ReadonlyMap<UserToolId, string | undefined>;
    /** Folder with one private folder per user and tool. */
    homes: string;
    /** First system user ID to give away. */
    firstUid: number;
    production: boolean;
    /** Who the server runs as. */
    uid?: number | undefined;
    platform?: NodeJS.Platform;
    system?: typeof SYSTEM;
    space?: (root: string) => Promise<Space>;
}

/** The ID of an account made with Google or GitHub, in its only form. */
const ACCOUNT = /^acct:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Starts the new name of a folder whose account was deleted. It keeps the system user taken, because the next person with the same one could reach what is left of the last. */
const GONE = 'gone-';

/** For what may be missing: gives `instead` then. */
const orIfMissing =
    <T>(instead: T) =>
    (error: unknown) => {

        if (reasonOf(error) === 'ENOENT') return instead;
        throw error;
    };

/** Whether this is a real folder. A system user could have put a link in their home, which leads to the files of somebody else. */
const isFolder = (path: string) => lstat(path).then((info) => info.isDirectory(), orIfMissing(false));

async function empty(folder: string) {

    for (const name of await readdir(folder).catch(orIfMissing([]))) await rm(join(folder, name), { recursive: true, force: true });
}

/**
 * Erases the conversations that the CLI keeps in a home. It has no switch for that. Nothing here goes on with one,
 * and they would outlive the project they belong to. The sign-in and everything else beside them stays.
 */
async function emptyChats(home: string, isRunning: () => boolean) {

    let folder = home;

    // Both have some: the first one the prompts, the second one everything that was said.
    for (const name of ['.grok', 'agent-host']) {

        folder = join(folder, name);

        if (!(await isFolder(folder))) return;

        const chats = join(folder, 'sessions');

        const old = chats + '.old';

        // Left there when the server stopped in the middle of it.
        await rm(old, { recursive: true, force: true });

        if (isRunning()) return;

        // Taken away in one step, so a run that starts right now makes a new one and never loses a part of it.
        await rename(chats, old).catch(orIfMissing(undefined));
        await rm(old, { recursive: true, force: true });
    }
}

/** Erases the copy of its large program that the CLI unpacked into a home while there was none for everybody. */
async function removeCopy(home: string) {

    const folder = join(home, '.grok');

    const copy = join(folder, 'runtime');

    if ((await isFolder(folder)) && (await isFolder(copy))) await rm(copy, { recursive: true, force: true });
}

/** Erases everything in a folder, or all but one entry. Of a link it takes the link, never what that leads to. */
async function emptyBut(folder: string, kept?: string) {

    const others = async () => (await readdir(folder)).filter((name) => name !== kept);

    for (const name of await others()) await rm(join(folder, name), { recursive: true, force: true });

    if ((await others()).length) throw new Error('Something is left in a folder');
}

/** No sign-in is that large. A file with its name could otherwise fill the memory of the server, which reads it. */
const MAX_SIGN_IN_BYTES = 1024 * 1024;

/** Leaves nothing in a home but the file with the sign-in, and that only when it is a real one. */
async function keepSignIn(home: string, tool: HomeToolId) {

    const [name, file] = HOMES[tool].signIn;

    const folder = join(home, name);

    if (!(await isFolder(home))) return;

    const info = (await isFolder(folder)) ? await lstat(join(folder, file)).catch(orIfMissing(undefined)) : undefined;

    if (!info?.isFile() || info.size > MAX_SIGN_IN_BYTES) return emptyBut(home);

    await emptyBut(home, name);
    await emptyBut(folder, file);
}

/** About what such a copy takes, with some room for the next version. */
const COPY_BYTES = 400 * 1024 * 1024;

/**
 * The CLI on a server others use too. Every user signs in with an account of their own, kept in
 * a folder of their own. A server that runs as root gives each folder a system user of its own,
 * so neither the server's settings nor the sign-in of another user is in reach of a run. Each tool of
 * a user has its own folder and system user, so none of them reaches the sign-in of another one either.
 */
export function createServerGrok({
    executable,
    userTools = new Map(),
    homes,
    firstUid,
    production,
    uid = process.getuid?.(),
    platform = process.platform,
    system = SYSTEM,
    space = spaceOf,
}: ServerGrokOptions): ServerGrok {

    const root = uid === 0;

    const programs = new Map<HomeToolId, string | undefined>([...(executable ? [['grok-build', executable] as const] : []), ...userTools]);

    // One folder at a time, so that two users never get the same system user.
    let queue: Promise<unknown> = Promise.resolve();

    function inTurn<T>(work: () => Promise<T>) {

        const result = queue.then(work);

        queue = result.catch(() => {});

        return result;
    }

    /** Folders of accounts that were made ready and may still be empty. */
    const ready = new Set<string>();

    /** Folders of deleted accounts. A request that was on its way must not make them again. */
    const deleted = new Set<string>();

    function folderOf(owner: string, tool: HomeToolId) {

        // The folders of Grok Build came first and have no prefix. The names of all of them start in another way.
        const prefix = tool === 'grok-build' ? '' : tool + '-';

        const account = ACCOUNT.exec(owner)?.[1];

        if (account) return join(homes, prefix + 'a-' + account);

        // Names of users come from the settings and are plain, but "." and ".." are names too.
        if (!/^(\*|[a-z0-9._+-]{1,40})$/.test(owner)) throw new Error('Unexpected user name');

        return join(homes, prefix + (owner === '*' ? 'everybody' : 'u-' + owner));
    }

    /** The tool of a folder and what is left of its name, which says for whom it was made. */
    function split(name: string): { tool: HomeToolId; rest: string } {

        const tool = USER_TOOLS.find((id) => name.startsWith(id + '-'));

        return tool ? { tool, rest: name.slice(tool.length + 1) } : { tool: 'grok-build', rest: name };
    }

    /** The account a folder was made for; undefined for every other folder. */
    function accountOf(name: string) {

        const { rest } = split(name);

        const owner = 'acct:' + rest.slice(2);

        return rest.startsWith('a-') && ACCOUNT.test(owner) ? owner : undefined;
    }

    /** The user a folder was made for; undefined for every other folder. */
    function userOf(name: string) {

        const { rest } = split(name);

        if (rest === 'everybody') return '*';

        return rest.startsWith('u-') ? rest.slice(2) : accountOf(name);
    }

    async function freeUid() {

        const owners = await Promise.all((await readdir(homes)).map((name) => system.ownerOf(join(homes, name))));

        let free = firstUid;

        while (owners.includes(free)) free++;

        return free;
    }

    /** Makes the private folder and gives it to a system user, which it then stands for. */
    async function makeFolder(path: string) {

        await mkdir(homes, { recursive: true });

        // The system users pass through it and cannot list it.
        if (root) await chmod(homes, 0o711);

        let owner = await system.ownerOf(path);

        // One that still belongs to root was left half made.
        if (!owner) {

            await rm(path, { recursive: true, force: true });

            const free = root ? await freeUid() : uid;

            await mkdir(path, { mode: 0o700 });

            if (root) await system.own(path, free!);
            owner = free;
        }

        await chmod(path, 0o700);

        // Tells `tidy` when somebody needed it last.
        await utimes(path, new Date(), new Date());

        return root ? { uid: owner!, gid: owner! } : undefined;
    }

    let shared: ReturnType<typeof shareGrok> | undefined;

    /**
     * The program that everybody shares. It is unpacked when `tidy` or the first user asks for it and not before,
     * because the check of the CAD compiler comes first, which has a time limit and needs the processor.
     */
    async function getProgram(): Promise<Program> {

        // As one and the same system user, anybody could change it.
        if (!root || !executable || !(await works('grok-build'))) return { isCopied: true };

        return (shared ??= shareGrok({ executable, firstUid, share: system.share }));
    }

    /** Whether there is no room for one more account. A folder that was emptied only keeps its system user and takes none. */
    async function isFull(path: string, { isCopied }: Program) {

        const folders = (await readdir(homes).catch(() => [])).filter(accountOf).map((name) => join(homes, name));

        const used = await Promise.all(folders.map(async (folder) => ready.has(folder) || (await readdir(folder)).length > 0));

        // Whoever signs in again has what takes the room already.
        if (used[folders.indexOf(path)]) return false;

        if (used.filter(Boolean).length >= MAX_TOOL_FOLDERS) return true;

        const { free, total } = await space(homes);

        // The CLI would write until nothing is left for the projects of the others.
        return isAlmostFull({ free: isCopied ? free - COPY_BYTES : free, total });
    }

    /** Whether a home would get an own copy of the program that the volume cannot take. That can also happen to somebody who is signed in already. */
    async function hasNoRoomForCopy(home: string) {

        if (await isFolder(join(home, '.grok/runtime'))) return false;

        const { free, total } = await space(homes);

        return isAlmostFull({ free: free - COPY_BYTES, total });
    }

    function assertPossible(tool: HomeToolId, command: string | undefined): asserts command is string {

        const { setting } = HOMES[tool];

        if (!command) throw new Error(setting + ' is missing');

        if (!isAbsolute(command)) throw new Error(setting + ' must be an absolute path');

        if (!root && production) throw new Error('the server does not run as root, so it cannot give ' + nameOf(tool) + ' a system user of its own');
    }

    /** Proves that the CLI starts, as whom, and that it can start nothing else. Throws with the reason for the log. */
    async function prove(tool: HomeToolId) {

        const command = programs.get(tool);

        assertPossible(tool, command);

        // Whoever signs in would replace the sign-in of the person at the computer.
        if (tool === 'claude-code' && platform === 'darwin') throw new Error('on a Mac it keeps its sign-in in the keychain and not in the folder of each user');

        // The image has these only when it was built for them.
        if (tool !== 'grok-build' && !(await Bun.file(command).exists())) throw new Error('there is no program at ' + HOMES[tool].setting);

        const trial = join(homes, '.trial');

        await inTurn(async () => {

            await rm(trial, { recursive: true, force: true });

            const user = await makeFolder(trial);

            try {

                const isGrok = tool === 'grok-build';

                const version = await startAs(command, trial, user, system.run, isGrok ? {} : USER_TOOL_ENV);

                if (user) await system.confine(tool, { executable: command, loginHome: trial, runAs: user, ...(!isGrok && { hosted: true }) });

                console.log('Users can sign in with their own ' + nameOf(tool) + ': ' + version + '.');
            } finally {

                await rm(trial, { recursive: true, force: true });
            }
        });
    }

    const proofs = new Map<HomeToolId, { at: number; ok: Promise<boolean> }>();

    const reported = new Map<HomeToolId, string>();

    async function works(tool: HomeToolId) {

        const current = proofs.get(tool) ?? {
            at: Date.now(),
            ok: prove(tool).then(
                () => true,
                (error: unknown) => {

                    const reason = error instanceof Error ? error.message : 'unknown error';

                    if (reason !== reported.get(tool)) console.error('Users cannot sign in with their own ' + nameOf(tool) + ': ' + reason + '.');
                    reported.set(tool, reason);

                    return false;
                },
            ),
        };

        proofs.set(tool, current);

        const ok = await current.ok;

        // A slow start of the machine must not switch it off for good.
        if (!ok && proofs.get(tool) === current && Date.now() - current.at > RETRY_MS) proofs.delete(tool);

        return ok;
    }

    // Asked at the start, because the first start of a program can take longer than the page waits.
    for (const tool of programs.keys()) void works(tool);

    return {
        userTools: userTools.size
            ? {
                  ids: [...userTools.keys()],
                  clean: (owner, tool, isRunning = () => false) =>
                      inTurn(async () => {

                          if (!isRunning()) await keepSignIn(folderOf(owner, tool), tool);
                      }),
              }
            : undefined,
        async find(owner, { tool = 'grok-build', prepare = false, limited = false } = {}) {

            const command = programs.get(tool);

            if (!command || !(await works(tool))) return { problem: unavailable(tool) };

            const isGrok = tool === 'grok-build';

            const setup = { executable: command, loginHome: folderOf(owner, tool), ...(!isGrok && { hosted: true }) };

            if (!prepare) return setup;

            const { loginHome } = setup;

            // The other tools have nothing to share.
            const program: Program = isGrok ? await getProgram() : { isCopied: false };

            try {

                return await inTurn(async () => {

                    if (deleted.has(loginHome)) throw new Error('This account was deleted');

                    if (limited && (await isFull(loginHome, program))) return { problem: full(tool) };

                    if (program.isCopied && (await hasNoRoomForCopy(loginHome))) return { problem: full(tool) };

                    const runAs = await makeFolder(loginHome);

                    if (ACCOUNT.test(owner)) ready.add(loginHome);

                    return { ...setup, runtime: program.runtime, runAs };
                });
            } catch (error) {

                console.error('Could not prepare the ' + nameOf(tool) + ' folder of a user', reasonOf(error));
                throw new AgentError('The server could not prepare your ' + nameOf(tool) + ' folder. Try again later.', 'cli_broken', { cause: error });
            }
        },
        async operatorUser(loginHome) {

            assertPossible('grok-build', executable);

            if (!root) return undefined;

            // Only the names of users start with u-. The folder keeps the system user taken.
            const folder = join(homes, 'operator');

            const user = await inTurn(() => makeFolder(folder));

            await startAs(executable, loginHome ?? folder, user, system.run);

            return user;
        },
        runtime: async () => (await getProgram()).runtime,
        async forget(owner, { tool = 'grok-build', forever = false } = {}) {

            const path = folderOf(owner, tool);

            await inTurn(async () => {

                if (forever) deleted.add(path);

                // The empty folder stays, so its system user is never given to somebody else.
                await empty(path);
                ready.delete(path);

                if (!forever) return;

                const user = await system.ownerOf(path);

                // Without system users of their own, or half made, there is none to keep.
                if (!root || !user) return rm(path, { recursive: true, force: true });

                const gone = join(homes, GONE + user);

                await rename(path, gone);
                // What a program that was just ending could still store.
                await empty(gone);
            });
        },
        async forgetChats(owner, isRunning) {

            await inTurn(() => emptyChats(folderOf(owner, 'grok-build'), isRunning));
        },
        async tidy(isBusy) {

            const last = shared;

            // What went wrong the last time can work now.
            if (last && (await last).isCopied && shared === last) shared = undefined;

            const { isCopied } = await getProgram();

            for (const name of await readdir(homes).catch(() => [])) {

                const path = join(homes, name);

                const { tool } = split(name);

                const attempt = (work: () => Promise<void>) =>
                    inTurn(work).catch((error: unknown) => console.error('Could not clean a ' + nameOf(tool) + ' folder', reasonOf(error)));

                const owner = userOf(name);

                if (owner === undefined && !name.startsWith(GONE)) continue;

                const isTaken = () => owner !== undefined && isBusy(owner, tool);

                // A crash and older versions of this server left conversations and copies.
                if (owner !== undefined)
                    await attempt(async () => {

                        if (tool === 'grok-build') return emptyChats(path, isTaken);

                        if (isTaken()) return;

                        const { atime, mtime } = await stat(path);

                        await keepSignIn(path, tool);
                        // This is no use of it.
                        await utimes(path, atime, mtime);
                    });

                await attempt(async () => {

                    if (!isCopied && !isTaken()) await removeCopy(path);
                });

                await attempt(async () => {

                    // The team keeps its sign-ins. A folder without an owner should be empty, unless the server stopped in the middle of it.
                    const isOver = owner === undefined || (accountOf(name) && Date.now() - (await stat(path)).mtimeMs >= TOOL_FOLDER_IDLE_MS);

                    if (!isOver || isTaken()) return;

                    await empty(path);
                    ready.delete(path);
                });
            }
        },
    };
}
