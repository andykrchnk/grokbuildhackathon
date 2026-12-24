import { chmod, lchown, lstat, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { makeFolder, removeFolder } from './cli-folder.ts';
import { capture, give } from './cli-process.ts';
import { confined, environment } from './grok-process.ts';

import type { RunAs } from './index.ts';

// Some builds of the CLI, such as the one for macOS, are a small program that unpacks a large one, of 350 MB, into every
// home. One copy is enough for everybody. The one for Linux is a single program that unpacks nothing.
// It cannot be part of an image: that keeps the times of the files only in whole seconds, and the CLI would unpack it again.

const UNPACK_TIME = 60_000;

const TRY_TIME = 30_000;

/** The CLI lists here what it unpacked, and compares the list with the files at every start. */
const LIST = '.unpacked';

const ROOT: RunAs = { uid: 0, gid: 0 };

/** Everybody may read and run it from now on, and only this server may change it. */
async function lock(path: string, owner: RunAs | undefined) {

    const info = await lstat(path);

    if (owner) await lchown(path, owner.uid, owner.gid);

    if (info.isSymbolicLink()) return;

    if (info.isDirectory()) for (const name of await readdir(path)) await lock(join(path, name), owner);

    await chmod(path, info.isDirectory() || info.mode & 0o100 ? 0o755 : 0o644);
}

/** Throws where somebody else could put a program of their own in the place of a folder that belongs to root. */
async function assertStays(folder: string) {

    const { uid, mode } = await stat(dirname(folder));

    const isShared = (mode & 0o022) !== 0;

    if (uid !== 0 || (isShared && !(mode & 0o1000))) throw new Error('other users can replace what is in the folder for temporary files');
}

type Trial = { executable: string; runtime: string; runAs?: RunAs };

/** Starts the CLI in an empty home with the cheapest command that needs the large program. It works without a sign-in. */
async function tryModels({ executable, runtime, runAs }: Trial, timeoutMs: number, signal?: AbortSignal) {

    const home = await makeFolder('grok-home');

    try {

        if (runAs) await give(home, runAs);

        const { exit, diagnosis, late } = await capture(
            { executable, args: ['models'], env: environment(home, { runtime }), runAs: confined(runAs, executable) },
            timeoutMs,
            signal,
        );

        if (late) throw new Error('the CLI took too long');

        if (exit.code !== 0) {

            // The home is empty, so this can name nobody.
            const reason = stripVTControlCharacters(diagnosis).trim().split('\n')[0]?.slice(0, 300);

            throw new Error('the CLI ended with ' + (exit.error?.code ?? exit.signal ?? 'code ' + exit.code) + (reason && ': ' + reason));
        }

        const own = await lstat(join(home, '.grok/runtime')).catch(() => undefined);

        return { hasOwnCopy: own !== undefined };
    } finally {

        await removeFolder(home);
    }
}

/** Takes away what is not part of the program, and finds out whether it is there. */
async function hasProgram(folder: string) {

    let found = false;

    for (const entry of await readdir(folder, { withFileTypes: true })) {

        // Marks of this one start. Nobody else could write them, and without them nobody tries.
        if (!entry.isDirectory()) await rm(join(folder, entry.name));
        else found ||= (await readdir(join(folder, entry.name))).includes(LIST);
    }

    return found;
}

export type RuntimeOptions = {
    executable: string;
    /** Unpacks as this user, because the CLI never runs as root. Afterwards the files belong to root. */
    runAs?: RunAs;
    /** Somebody else, for whom the CLI has to work with these files. */
    tryAs?: RunAs;
};

/**
 * Unpacks the large program once for everybody, into a new folder for temporary files that goes away with this server.
 * Returns the folder only after the CLI worked with it for `tryAs`, and nothing when this CLI has nothing to unpack.
 * Throws with the reason for the log.
 */
export async function shareRuntime({ executable, runAs, tryAs = runAs }: RuntimeOptions, signal?: AbortSignal) {

    const runtime = await makeFolder('grok-runtime');

    try {

        if (runAs) {

            await assertStays(runtime);
            await give(runtime, runAs);
        }

        const { hasOwnCopy } = await tryModels({ executable, runtime, runAs }, UNPACK_TIME, signal);

        if (!hasOwnCopy && !(await readdir(runtime)).length) {

            await removeFolder(runtime);

            return undefined;
        }

        if (!(await hasProgram(runtime))) throw new Error('the CLI did not unpack its program there');

        await lock(runtime, runAs && ROOT);

        if ((await tryModels({ executable, runtime, runAs: tryAs }, TRY_TIME, signal)).hasOwnCopy) throw new Error('the CLI unpacked a copy of its own all the same');

        return runtime;
    } catch (error) {

        await removeFolder(runtime);
        throw error;
    }
}
