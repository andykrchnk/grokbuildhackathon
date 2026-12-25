import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DesignFormatError, NotImplementedError } from '@repo/types';

import { capacityOf, createCalculation, type CalculationKind } from './calculation.ts';

// Before every worker: `print` for one line, and `seen`, which waits until the test has made a file.
const TOOLS = `
import { existsSync, writeSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { text } from 'node:stream/consumers';
const problem = JSON.parse(await text(process.stdin));
const print = (line) => writeSync(1, JSON.stringify(line) + '\\n');
const seen = async (file) => { while (!existsSync(file)) await pause(5); };
`;

const single = { places: 1, shared: undefined };

/** Calculations of one kind that run this code. */
async function kind(t: TestContext, code: string, limits: Partial<CalculationKind> = {}, capacity: Partial<ReturnType<typeof capacityOf>> = {}, tools = TOOLS) {

    const root = await mkdtemp(join(tmpdir(), 'calculation-'));

    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'worker.mjs'), tools + code);

    const worker = pathToFileURL(join(root, 'worker.mjs'));

    const texts = { busy: 'busy', tooSlow: 'too slow', outOfMemory: 'out of memory' };

    const calculate = createCalculation<unknown, unknown, unknown>({ worker, timeLimit: 50_000, heap: 64, maxWaiting: 4, ...texts, ...limits }, { ...single, ...capacity });

    return { root, calculate };
}

test('pieces arrive while the rest is still computed', { timeout: 30_000 }, async (t) => {

    // The real worker's side, with a calculation that never pauses after its first piece. It ends only because the test saw that piece.
    const { root, calculate } = await kind(
        t,
        `import { existsSync } from 'node:fs';
        const { answer } = await import(${JSON.stringify(new URL('./worker.ts', import.meta.url).href)});
        await answer(async ({ file, value }, send) => { await send('first'); while (!existsSync(file)); await send('second'); return value; });`,
        {},
        {},
        '',
    );

    const file = join(root, 'go');

    const pieces: unknown[] = [];

    const answer = await calculate(
        { file, value: 'ünïcode \u2028 "' },
        {
            onPiece: (piece) => {

                pieces.push(piece);
                void writeFile(file, '');
            },
        },
    );

    assert.equal(answer, 'ünïcode \u2028 "');
    assert.deepEqual(pieces, ['first', 'second']);
});

test('a calculation that cannot answer says why', async (t) => {

    const { calculate } = await kind(
        t,
        `if (problem.print) print(problem.print); if (problem.kill) process.kill(process.pid, 'SIGKILL'); if (problem.throw) throw new Error('unexpected');`,
    );

    const isKind = (type: abstract new () => Error, message: string) => (error: unknown) => error instanceof Error && error.constructor === type && error.message.includes(message);

    await assert.rejects(calculate({ print: { refusal: 'Move the parts apart.' } }), isKind(DesignFormatError, 'Move the parts apart.'));
    await assert.rejects(calculate({ print: { missing: 'Turned joints is not implemented' } }), (error: unknown) => {

        assert.ok(error instanceof NotImplementedError);
        assert.equal(error.message, 'Turned joints is not implemented');

        return true;
    });
    await assert.rejects(calculate({ print: { failure: 'A collider needs a hull' } }), isKind(Error, 'A collider needs a hull'));
    await assert.rejects(calculate({ throw: true }), isKind(Error, 'unexpected'));
    await assert.rejects(calculate({ print: 'Some library says hello' }), isKind(Error, 'without an answer'));

    // Linux and Node both end a process that finds no more memory.
    await assert.rejects(calculate({ kill: true }), isKind(DesignFormatError, 'out of memory'));
});

test('a calculation that takes too long is stopped and makes room', async (t) => {

    const { calculate } = await kind(t, `if (problem.wait) setInterval(() => {}, 1000); else print({ answer: 'done' });`, { timeLimit: 100 });

    await assert.rejects(calculate({ wait: true }), { message: 'too slow' });

    const { calculate: patient } = await kind(t, `if (problem.wait) { print({ piece: 1 }); setInterval(() => {}, 1000); } else print({ answer: 'done' });`);

    const controller = new AbortController();

    // Whoever stops it gets their own reason back, and the next one its place.
    const stopped = patient({ wait: true }, { signal: controller.signal, onPiece: () => controller.abort(new Error('changed my mind')) });

    const next = patient({});

    await assert.rejects(stopped, /changed my mind/);
    assert.equal(await next, 'done');
    await assert.rejects(patient({}, { signal: controller.signal }), /changed my mind/);
});

test('the time when the computer sleeps does not count', { timeout: 30_000 }, async (t) => {

    const { root, calculate } = await kind(t, `print({ piece: 'started' }); await seen(problem.file); print({ answer: 'done' });`, { timeLimit: 2000 });

    const file = join(root, 'go');

    const onPiece = () => {

        // Like a laptop that was closed: nothing here runs, and the clock is past the limit when it goes on.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2200);
        // The rest of the work takes a moment after that.
        setTimeout(() => void writeFile(file, ''), 50);
    };

    assert.equal(await calculate({ file }, { onPiece }), 'done');
});

test('a calculation gets none of the settings of the server', async (t) => {

    process.env.CALCULATION_SECRET = 'secret';
    t.after(() => delete process.env.CALCULATION_SECRET);

    const { calculate } = await kind(t, `print({ answer: Object.keys(process.env) });`);

    const names = (await calculate({})) as string[];

    assert.ok(names.includes('PATH'));
    assert.ok(!names.includes('CALCULATION_SECRET'));
});

test('calculations of the team go first', async (t) => {

    const { root, calculate } = await kind(t, `print({ piece: 0 }); if (problem.file) await seen(problem.file); print({ answer: 0 });`);

    const file = join(root, 'go');

    const order: string[] = [];

    const add = (name: string, isTeam: boolean) => calculate({}, { isTeam, onPiece: () => order.push(name) });

    const first = calculate({ file });

    const others = [add('member', false), add('team 1', true), add('team 2', true)];

    await writeFile(file, '');
    await Promise.all([first, ...others]);
    assert.deepEqual(order, ['team 1', 'team 2', 'member']);
});

test('a small server runs one calculation at a time, whatever it is', async (t) => {

    const capacity = capacityOf(1e9);

    const events: string[] = [];

    // Each takes a moment, in which another one would start if it could.
    const code = `print({ piece: 'start' }); await pause(150); print({ piece: 'end' }); print({ answer: 0 });`;

    const kinds = [await kind(t, code, {}, capacity), await kind(t, code, {}, capacity)];

    await Promise.all([...kinds, ...kinds].map(({ calculate }) => calculate({}, { onPiece: (piece) => events.push(String(piece)) })));
    assert.deepEqual(events, ['start', 'end', 'start', 'end', 'start', 'end', 'start', 'end']);

    // With more memory, a simulation does not wait for a stress test, and later two of each fit.
    assert.deepEqual([capacityOf(4e9), capacityOf(8e9)], [single, { places: 2, shared: undefined }]);
});
