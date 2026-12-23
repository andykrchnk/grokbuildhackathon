import { expect, spyOn, test } from 'bun:test';

import type { DesignSandbox } from '@repo/harness';

import { checkCadIsolation } from './cad-guard.ts';

const env = { CAD_RUNTIME: 'process', CAD_UID: '1000', CAD_GID: '1000', NODE_ENV: 'production' };

const built = { assembly: { name: 'Start-up check', groups: [] }, parts: [], joints: [] };

function sandboxOf(problems: string[], compile: DesignSandbox['compile'] = async () => built) {

    const compiled: string[] = [];

    const sandbox: DesignSandbox = {
        findIsolationProblems: async () => problems,
        compile: (source, signal) => {

            compiled.push(source.design);

            return compile(source, signal);
        },
    };

    return { sandbox, compiled };
}

/** The answer of the check and the line it logs. */
async function check(sandbox?: DesignSandbox, settings: Record<string, string> = env, root = true) {

    const logs = [spyOn(console, 'log').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})];

    try {

        const isolated = await checkCadIsolation(settings, { sandbox, root });

        return { isolated, lines: logs.flatMap(({ mock }) => mock.calls.map(([line]) => String(line))) };
    } finally {

        logs.forEach((log) => log.mockRestore());
    }
}

test('true only when nothing leaks and a design builds', async () => {

    const good = sandboxOf([]);

    const { isolated, lines } = await check(good.sandbox);

    expect(isolated).toBe(true);
    expect(good.compiled).toHaveLength(1);
    expect(lines).toEqual([expect.stringContaining('is isolated')]);

    const leaking = sandboxOf(['it can read the settings of the server']);

    expect(await check(leaking.sandbox)).toEqual({ isolated: false, lines: [expect.stringContaining('it can read the settings of the server')] });
    expect(leaking.compiled).toEqual([]);

    const broken = sandboxOf([], async () => {

        throw new Error('built nothing', { cause: 'setpriv: setresuid failed: Operation not permitted' });
    });

    expect(await check(broken.sandbox)).toEqual({ isolated: false, lines: [expect.stringContaining('setresuid failed')] });
});

test('a sandbox that cannot be checked and a hosted server without root count as not isolated', async () => {

    expect((await check({ compile: async () => built })).isolated).toBe(false);
    expect((await check(sandboxOf([]).sandbox, env, false)).isolated).toBe(false);
});

test('says nothing where there is nothing to prove', async () => {

    // Docker isolates the compiler, and a developer builds only their own designs.
    expect(await check(sandboxOf([]).sandbox, { NODE_ENV: 'production' })).toEqual({ isolated: undefined, lines: [] });
    expect(await check(sandboxOf([]).sandbox, { CAD_RUNTIME: 'process' }, false)).toEqual({ isolated: undefined, lines: [] });
});
