import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type { AgentProblem } from '@repo/types';

import { AgentError } from './agent-error.ts';
import { capture } from './cli-process.ts';

import type { SystemUser } from './cli-barrier.ts';
import type { CliProblems } from './cli-problems.ts';

const SYSTEM_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin'];

// The first start after an install unpacks files and is checked by macOS, so it can take seconds.
const VERSION_TIME = 15_000;

/** How to know a tool. */
export type Marks = {
    problems: CliProblems;
    /** Finds the version in the answer to `--version`, as its first group. Other programs can have the same name, so it must also match the name. */
    version: RegExp;
    /** The first version that knows every option used here. */
    oldest?: string;
};

function isOlder(version: string, oldest: string) {

    const [found = [], needed = []] = [version, oldest].map((text) => text.split(/[^\d]/, 3).map(Number));

    const index = needed.findIndex((part, place) => part !== (found[place] ?? 0));

    return index >= 0 && (found[index] ?? 0) < needed[index]!;
}

type Trial = { executable: string; env: Record<string, string>; runAs?: SystemUser };

/** The version of a tool. Throws an AgentError when the program does not start, is something else or is too old. */
export async function readVersion({ problems, version, oldest }: Marks, { executable, env, runAs }: Trial, signal?: AbortSignal) {

    const { exit, output, diagnosis, late } = await capture({ executable, args: ['--version'], env, runAs }, VERSION_TIME, signal);

    const found = version.exec(output)?.[1];

    if (found) {

        if (oldest && isOlder(found, oldest)) throw problems.fail('outdated');

        return found;
    }

    if (late) throw problems.fail('slowStart');

    throw problems.startFailure({ exit, diagnosis, heard: output !== '', switched: Boolean(runAs) }) ?? problems.fail(output && exit.code === 0 ? 'otherProgram' : 'broken');
}

/**
 * Proves on a server that a tool starts and that it could start nothing else, for a user whose barrier the kernel holds.
 * Free of charge and without a sign-in. Throws with the reason for the log.
 */
export async function proveConfined(marks: Marks, { runAs, ...trial }: Trial, signal?: AbortSignal) {

    if (!runAs?.barrier) throw new Error('nothing keeps it from starting other programs');

    // A shell that has to start another program before it says something.
    async function canStart(user: SystemUser) {

        const { output } = await capture({ ...trial, executable: '/bin/sh', args: ['-c', '/bin/true && echo started'], runAs: user }, VERSION_TIME, signal);

        return output.trim() === 'started';
    }

    const { uid, gid } = runAs;

    // Or the answer below would prove nothing.
    if (!(await canStart({ uid, gid }))) throw new Error('no other program could be started to try the barrier');

    if (await canStart(runAs)) throw new Error('the kernel does not keep it from starting other programs');

    await readVersion(marks, { ...trial, runAs }, signal).catch((cause: unknown) => {

        throw new Error('it does not start while the kernel keeps it from starting other programs', { cause });
    });
}

export async function isFile(path: string) {

    try {

        return (await stat(path)).isFile();
    } catch {

        return false;
    }
}

/** Where a tool can be: on the PATH, in its own folders, then in those of the system. */
export function places(command: string, { path = '', folders, systemFolders = SYSTEM_FOLDERS }: { path?: string; folders: readonly string[]; systemFolders?: readonly string[] }) {

    const all = [...path.split(':').filter((folder) => isAbsolute(folder)), ...folders, ...systemFolders];

    return all.map((folder) => join(folder, command)).filter((file, index, files) => files.indexOf(file) === index);
}

/** The first of the files that is the tool. Otherwise what is wrong with the one that comes closest. */
export async function firstWorking(
    files: readonly string[],
    { problem, prove }: { problem: CliProblems['problem']; prove: (executable: string) => Promise<unknown> },
): Promise<{ executable: string } | { problem: AgentProblem }> {

    let found: AgentProblem | undefined;

    for (const executable of files) {

        if (!(await isFile(executable))) continue;

        try {

            await prove(executable);

            return { executable };
        } catch (error) {

            if (!(error instanceof AgentError) || !error.code) throw error;

            // A tool that does not start says more than another program with its name.
            if (!found || found.code === 'cli_missing') found = problem(error.code, { executable, message: error.message });
        }
    }

    return { problem: found ?? problem('cli_missing') };
}
