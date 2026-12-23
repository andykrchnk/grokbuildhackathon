import { afterEach, expect, spyOn, test } from 'bun:test';

import { $$memory } from './cli-memory.ts';
import { computer, failure } from './cli-fixture.ts';
import { start } from './cli-process.ts';
import { events, script } from './grok-fixture.ts';
import { $$grok } from './index.ts';

const spies: { mockRestore(): void }[] = [];

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

/** Linux counts one more stopped program each time it is asked. */
function memoryRunsOut() {

    let kills = 3;

    spies.push(spyOn($$memory, 'kills').mockImplementation(() => kills++));
}

test('reads how many programs were stopped because the memory was full', () => {

    expect($$memory.readKills('low 0\nhigh 0\nmax 41\noom 2\noom_kill 12\noom_group_kill 1\n')).toBe(12);
    expect($$memory.readKills('low 0\n')).toBe(0);
    expect($$memory.kills()).toBeGreaterThanOrEqual(0);
});

test('a program knows whether the memory was full while it ran', async () => {

    const launch = { executable: '/bin/sh', args: ['-c', 'exit 1'], cwd: '/', env: {} };

    expect((await start(launch).exited).outOfMemory).toBeUndefined();
    memoryRunsOut();
    expect(await start(launch).exited).toEqual({ code: 1, signal: null, outOfMemory: true });
});

// The large part of Grok Build is a program that the CLI starts, so that is the one Linux stops. The CLI then writes this.
const STOPPED = { type: 'error', message: 'This session stopped unexpectedly. Run `grok --resume abfb6c55-e1cd-4f65-af4b-09f803626bae` to continue it.' };

async function runOf(run: string) {

    await using machine = await computer();

    const provider = $$grok.create({ executable: await machine.install('grok', script({ run })), loginHome: machine.root });

    const work = async () => {

        for await (const _ of provider.run({
            sessionId: 'session-1',
            experimentId: 'experiment-1',
            message: 'Make a car',
            instructions: '',
            task: { requirements: 'Make a car' },
            previousIterations: [],
            workspace: machine.root,
        }));
    };

    return await failure(work());
}

test('a run whose program lost its memory says so, unless there is a better reason', async () => {

    const stopped = events(STOPPED) + 'exit 1\n';

    expect((await runOf(stopped)).message).toContain('could not finish');
    memoryRunsOut();
    expect(await runOf(stopped)).toEqual({ code: 'provider_failed', message: 'The server ran out of memory and had to stop Grok Build. Try again in a few minutes.' });
    expect((await runOf(events({ type: 'error', message: '429 Too Many Requests' }) + 'exit 1\n')).code).toBe('rate_limited');
});
