import { chownSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DesignFormatError } from '@repo/types';

import { kernelFilter } from './kernel-filter.ts';

export const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

const RUNNER = join(PACKAGE_ROOT, 'runner', 'run.mjs');

/** The files that the runner imports: one computes booleans once, the other measures solids. */
const HELPERS = ['booleans.mjs', 'extent.mjs'].map((name) => join(PACKAGE_ROOT, 'runner', name));

const PROBE = join(PACKAGE_ROOT, 'runner', 'probe.mjs');

const MODULES = sep + 'node_modules' + sep;

/** For people the short version; the server logs the cause when it starts. */
export const notGuarded = (cause: string) => new DesignFormatError('This server could not start the CAD compiler safely, so it built nothing. Its log says why.', { cause });

/** What keeps a compiler away from a server that runs as root: another system user and a kernel filter. */
export interface Guard {
    uid: number;
    gid: number;
    /** The file with the kernel filter. */
    filter: string;
}

let filterFile: string | undefined;

// The folder around it opens only for root, so no compiler can change the filter for the next one.
function writeFilter() {

    const file = join(mkdtempSync(join(tmpdir(), 'tendon-filter-')), 'filter.bpf');

    writeFileSync(file, kernelFilter());

    return file;
}

/**
 * The guard for a compiler place. Each place has a system user of its own, so designs of different people that
 * build at the same time cannot reach each other. A server without root has nobody to switch to and gets none.
 */
export function guardOf(slot: number, env: Readonly<Record<string, string | undefined>> = process.env, root = process.getuid?.() === 0): Guard | undefined {

    if (!root) return undefined;

    const uid = Number(env.CAD_UID);

    const gid = Number(env.CAD_GID ?? env.CAD_UID);

    if (![uid, gid].every((id) => Number.isSafeInteger(id) && id > 0))
        throw new DesignFormatError('The server runs as root, and the CAD compiler has no system user of its own. Set CAD_UID and CAD_GID, or start the server as another user.');

    return { uid: uid + slot, gid, filter: (filterFile ??= writeFilter()) };
}

/** An empty folder for one build that no other system user can open. */
export function createWorkFolder(guard?: Guard) {

    const work = mkdtempSync(join(realpathSync(tmpdir()), 'tendon-cad-'));

    try {

        // Without it, Node guesses from the text of a design which kind of module it is.
        writeFileSync(join(work, 'package.json'), '{"type":"module"}');

        if (guard) chownSync(work, guard.uid, guard.gid);
    } catch (error) {

        rmSync(work, { recursive: true, force: true });
        throw guard ? notGuarded(error instanceof Error ? error.message : 'unknown error') : error;
    }

    return work;
}

function folderOf(path: string) {

    const real = realpathSync(path);

    return real.slice(0, real.lastIndexOf(MODULES) + MODULES.length - 1);
}

const packagesIn = (folder: string) => readdirSync(folder).flatMap((name) => (name.startsWith('@') ? readdirSync(join(folder, name)).map((inner) => join(name, inner)) : [name]));

let libraries: string[] | undefined;

/** The folders of replicad, OpenCascade and what they import, and nothing else that is installed. */
export function libraryFolders() {

    const links = join(PACKAGE_ROOT, 'node_modules');

    const found = new Set(['replicad', 'replicad-opencascadejs'].map((name) => folderOf(join(links, name))));

    // pnpm gives each package a folder with links to those it imports. The set grows while it is read.
    for (const folder of found) if (folder.includes(sep + '.pnpm' + sep)) for (const name of packagesIn(folder)) found.add(folderOf(join(folder, name)));

    return [links, ...found];
}

/** Node's own rules for a build: no child processes, workers or addons, and only these files. */
export function nodeRules(work: string) {

    libraries ??= libraryFolders();

    return ['--permission', ...[RUNNER, ...HELPERS, ...libraries, work].map((path) => '--allow-fs-read=' + path), '--allow-fs-write=' + work, '--max-old-space-size=320'];
}

// Node's heap limit does not cover buffers. When the container runs out of memory, Linux
// should stop the compiler and not the server. A system without this setting carries on.
const EXPENDABLE = '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"';

/**
 * Puts the guard in front of a program. Bun's child_process ignores uid and gid, so the switch goes through
 * setpriv of util-linux, which also loads the filter. When it cannot do both, it does not start the program.
 */
export function guarded(program: string[], guard?: Guard) {

    if (!guard) return program;

    const { uid, gid, filter } = guard;

    return ['sh', '-c', EXPENDABLE, 'sh', 'setpriv', '--reuid=' + uid, '--regid=' + gid, '--clear-groups', '--no-new-privs', '--seccomp-filter=' + filter, ...program];
}

const node = () => (process.execPath.endsWith('node') ? process.execPath : 'node');

export const buildCommand = (work: string, guard?: Guard) => guarded([node(), ...nodeRules(work), RUNNER], guard);

/** Starts the probe as a build is started, but without Node's rules, so that its answers show what the system itself refuses. */
export const probeCommand = (guard?: Guard) => guarded([node(), PROBE, String(process.pid)], guard);

/** What is wrong with the isolation of a compiler, from the answers of the probe. Empty when all of it holds. */
export function isolationProblems(answers: string, guard?: Guard) {

    const [user, settings, network] = answers.trim().split(' ');

    return [
        !guard && 'it shares the system user of the server',
        guard && user !== String(guard.uid) && 'it runs as system user ' + user + ' and not as ' + guard.uid,
        settings !== 'refused' && 'it can read the settings of the server',
        network !== 'EPERM' && 'the kernel filter does not keep it off the network (' + network + ')',
    ].filter((problem) => typeof problem === 'string');
}
