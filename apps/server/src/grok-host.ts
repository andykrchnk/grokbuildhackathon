import { execFile } from 'node:child_process';
import { chmod, chown, lstat, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { $$grok, AgentError } from '@repo/agent';
import type { AgentProblem } from '@repo/types';

import { problem } from './connection-problems.ts';
import { GROK_FOLDER_IDLE_MS, MAX_GROK_FOLDERS } from './limits.ts';

// Where the Grok Build CLI of a user is, whose sign-in it uses and which system user runs it.

type Env = Readonly<Record<string, string | undefined>>;

export interface GrokSetup {
    executable: string;
    loginHome: string;
    /** The system user the CLI runs as; absent means the one of this server. */
    runAs?: { uid: number; gid: number };
}

export interface FindOptions {
    /** Makes what a run or a sign-in needs. */
    prepare?: boolean;
    /** Refuses to do that while the accounts of this server fill it up already. */
    limited?: boolean;
}

export interface GrokHost {
    /** The setup of one user, or why there is none. */
    find(owner: string, options?: FindOptions): Promise<GrokSetup | { problem: AgentProblem }>;
    /** Forgets the sign-in of a user, where this server keeps it. `forever`: the user is gone too, so nothing may name them any more. Can be repeated. */
    forget(owner: string, options?: { forever?: boolean }): Promise<void>;
    /** Empties the folders of accounts that nobody used for a long time. Never rejects. Absent where there are no accounts. */
    tidy?(isBusy: (owner: string) => boolean): Promise<void>;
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

/** Changes when the CLI is replaced or somebody signs in again. What a run met before then says nothing any more. */
export function traceGrok({ executable, loginHome }: GrokSetup) {

    return traceFiles([executable, join(loginHome, '.grok/auth.json')]);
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

const UNAVAILABLE = problem('cli_missing', 'Use a Grok API key here, or run TendonAI on your own computer, where it works with your own Grok Build.', {
    title: 'Grok Build is not set up on this server',
    docsUrl: TRY_IT,
});

const FULL = problem('not_allowed', 'Use a Grok API key or another provider, or try again in a few days.', { title: 'This server has no room for another Grok Build sign-in' });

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
};

// Exits with an error unless it runs as the given user, who can neither read the environment
// of the server nor become somebody else, and can start the CLI.
const CHECK_USER = 'test "$(id -u)" = "$1" || exit 11; if cat "/proc/$2/environ" >/dev/null 2>&1; then exit 12; fi; cd "$HOME" || exit 13; exec "$3" --version';

const REASONS: Record<number, string> = {
    11: 'the system user could not be changed',
    12: 'the environment of the server would be readable',
    13: 'the home folder cannot be opened by its system user; it and every folder above it need the x permission',
};

/** Starts a program once, as the user and in the home it will run with. Throws with the reason for the log. */
export async function startAs(command: string, home: string, user: GrokSetup['runAs'], run = SYSTEM.run) {

    const options = { env: { HOME: home, PATH: '/usr/bin:/bin', GROK_DISABLE_AUTOUPDATER: '1' }, timeout: 20_000 };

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
}

export interface ServerGrokOptions {
    /** GROK_BIN. */
    executable: string | undefined;
    /** Folder with one private folder per user. */
    homes: string;
    /** First system user ID to give away. */
    firstUid: number;
    production: boolean;
    /** Who the server runs as. */
    uid?: number | undefined;
    system?: typeof SYSTEM;
}

/** The ID of an account made with Google or GitHub, in its only form. */
const ACCOUNT = /^acct:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Starts the new name of a folder whose account was deleted. It keeps the system user taken, because the next person with the same one could reach what is left of the last. */
const GONE = 'gone-';

async function empty(folder: string) {

    const names = await readdir(folder).catch((error: unknown) => {

        if (reasonOf(error) === 'ENOENT') return [];
        throw error;
    });

    for (const name of names) await rm(join(folder, name), { recursive: true, force: true });
}

/**
 * The CLI on a server others use too. Every user signs in with an account of their own, kept in
 * a folder of their own. A server that runs as root gives each folder a system user of its own,
 * so neither the server's settings nor the sign-in of another user is in reach of a run.
 */
export function createServerGrok({ executable, homes, firstUid, production, uid = process.getuid?.(), system = SYSTEM }: ServerGrokOptions): ServerGrok {

    const root = uid === 0;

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

    function folderOf(owner: string) {

        const account = ACCOUNT.exec(owner)?.[1];

        if (account) return join(homes, 'a-' + account);

        // Names of users come from the settings and are plain, but "." and ".." are names too.
        if (!/^(\*|[a-z0-9._+-]{1,40})$/.test(owner)) throw new Error('Unexpected user name');

        return join(homes, owner === '*' ? 'everybody' : 'u-' + owner);
    }

    /** The account a folder was made for; undefined for every other folder. */
    function accountOf(name: string) {

        const owner = 'acct:' + name.slice(2);

        return name.startsWith('a-') && ACCOUNT.test(owner) ? owner : undefined;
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

    /** Whether one more account would be too many. A folder that was emptied only keeps its system user and takes no room. */
    async function isFull(path: string) {

        const folders = (await readdir(homes).catch(() => [])).filter(accountOf).map((name) => join(homes, name));

        const used = await Promise.all(folders.map(async (folder) => ready.has(folder) || (await readdir(folder)).length > 0));

        return !used[folders.indexOf(path)] && used.filter(Boolean).length >= MAX_GROK_FOLDERS;
    }

    function assertPossible(command: string) {

        if (!isAbsolute(command)) throw new Error('GROK_BIN must be an absolute path');

        if (!root && production) throw new Error('the server does not run as root, so it cannot give Grok Build a system user of its own');
    }

    /** Proves that the CLI starts, and as whom. Throws with the reason for the log. */
    async function prove(command: string) {

        assertPossible(command);

        const trial = join(homes, '.trial');

        await inTurn(async () => {

            await rm(trial, { recursive: true, force: true });

            const user = await makeFolder(trial);

            try {

                console.log('Users can sign in with their own Grok Build: ' + (await startAs(command, trial, user, system.run)) + '.');
            } finally {

                await rm(trial, { recursive: true, force: true });
            }
        });
    }

    let proof: { at: number; ok: Promise<boolean> } | undefined;

    let reported: string | undefined;

    async function works(command: string) {

        proof ??= {
            at: Date.now(),
            ok: prove(command).then(
                () => true,
                (error: unknown) => {

                    const reason = error instanceof Error ? error.message : 'unknown error';

                    if (reason !== reported) console.error('Users cannot sign in with their own Grok Build: ' + reason + '.');
                    reported = reason;

                    return false;
                },
            ),
        };

        const current = proof;

        const ok = await current.ok;

        // A slow start of the machine must not switch it off for good.
        if (!ok && proof === current && Date.now() - current.at > RETRY_MS) proof = undefined;

        return ok;
    }

    // Asked at the start, because the first start of a program can take longer than the page waits.
    if (executable) void works(executable);

    return {
        async find(owner, { prepare = false, limited = false } = {}) {

            if (!executable || !(await works(executable))) return { problem: UNAVAILABLE };

            const loginHome = folderOf(owner);

            if (!prepare) return { executable, loginHome };

            try {

                return await inTurn(async () => {

                    if (deleted.has(loginHome)) throw new Error('This account was deleted');

                    if (limited && (await isFull(loginHome))) return { problem: FULL };

                    const runAs = await makeFolder(loginHome);

                    if (ACCOUNT.test(owner)) ready.add(loginHome);

                    return { executable, loginHome, runAs };
                });
            } catch (error) {

                console.error('Could not prepare the Grok Build folder of a user', reasonOf(error));
                throw new AgentError('The server could not prepare your Grok Build folder. Try again later.', 'cli_broken', { cause: error });
            }
        },
        async operatorUser(loginHome) {

            if (!executable) throw new Error('GROK_BIN is missing');
            assertPossible(executable);

            if (!root) return undefined;

            // Only the names of users start with u-. The folder keeps the system user taken.
            const folder = join(homes, 'operator');

            const user = await inTurn(() => makeFolder(folder));

            await startAs(executable, loginHome ?? folder, user, system.run);

            return user;
        },
        async forget(owner, { forever = false } = {}) {

            const path = folderOf(owner);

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
        async tidy(isBusy) {

            for (const name of await readdir(homes).catch(() => [])) {

                const path = join(homes, name);

                const owner = accountOf(name);

                if (!owner && !name.startsWith(GONE)) continue;

                await inTurn(async () => {

                    // One without an owner should be empty, unless the server stopped in the middle of it.
                    if (owner && (isBusy(owner) || Date.now() - (await stat(path)).mtimeMs < GROK_FOLDER_IDLE_MS)) return;

                    await empty(path);
                    ready.delete(path);
                }).catch((error: unknown) => console.error('Could not clean a Grok Build folder', reasonOf(error)));
            }
        },
    };
}
