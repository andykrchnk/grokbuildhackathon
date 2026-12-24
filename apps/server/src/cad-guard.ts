import { $$harness, type DesignSandbox } from '@repo/harness';
import type { DesignSource } from '@repo/types';

import { timeLimit } from './time-limit.ts';

// The server waits for the answer before it lets anybody in.
const TIME_LIMIT = 14000;

const TINY: DesignSource = {
    design: "import { makeBox } from 'replicad';\nexport function design() {\n    const box = makeBox([0, 0, 0], [10, 10, 10]);\n    return { box };\n}\n",
    assembly: {
        version: 1,
        name: 'Start-up check',
        joints: [],
        parts: [
            {
                id: 'box',
                name: 'Box',
                geometry: 'box',
                motion: 'fixed',
                material: { name: 'Steel', density: 7850, friction: 0.3 },
                transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            },
        ],
    },
};

/** Tries out what a design could reach, and that a design still builds. Throws with the reason when either is wrong. */
async function tryOut(sandbox: DesignSandbox, signal: AbortSignal) {

    const problems = await sandbox.findIsolationProblems?.(signal);

    if (!problems) throw new Error('this sandbox cannot be checked');

    if (problems.length) throw new Error(problems.join(', '));

    await sandbox.compile(TINY, signal);
}

function reasonOf(error: unknown) {

    if (!(error instanceof Error)) return 'unknown error';

    return typeof error.cause === 'string' ? error.cause : error.message;
}

export interface CadCheckOptions {
    sandbox?: DesignSandbox;
    root?: boolean;
}

/**
 * Proves at startup that the CAD compiler keeps a design away from this server: it is a system user of its own,
 * cannot read the settings of the server, gets no network and still builds. True only then, so that the server
 * can take designs of people nobody knows. Undefined where nothing has to be proved, because the compiler runs
 * in Docker or on somebody's own computer.
 */
export async function checkCadIsolation(
    env: Readonly<Record<string, string | undefined>>,
    { sandbox = $$harness.createSandbox(), root = process.getuid?.() === 0 }: CadCheckOptions = {},
): Promise<boolean | undefined> {

    if (env.CAD_RUNTIME !== 'process' || (!root && env.NODE_ENV !== 'production')) return undefined;

    const signal = timeLimit(TIME_LIMIT);

    try {

        if (!root) throw new Error('only a server that runs as root can give it a system user of its own');

        await tryOut(sandbox, signal);

        console.log('The CAD compiler is isolated: a system user of its own, no access to the settings of this server, no network.');

        return true;
    } catch (error) {

        console.error(
            'The CAD compiler is not isolated, so designs of people nobody knows are not safe here: ' + (signal.aborted ? 'the check took too long' : reasonOf(error)) + '.',
        );

        return false;
    }
}
