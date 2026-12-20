import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { BenchmarkChallengeZod } from '@repo/types';

import { $$benchmark, $$harness } from './index.ts';

const root = fileURLToPath(new URL('../../../benchmarks/', import.meta.url));

test('benchmark challenges freeze fixtures and expected verdicts', async () => {

    assert.deepEqual(await $$benchmark.list({ root }), ['pendulum', 'rover', 'wiper']);

    const wiper = await $$benchmark.load({ root }, 'wiper');

    assert.equal(wiper.fixtures.find((fixture) => fixture.id === 'working')?.expect, 'pass');
    assert.deepEqual(wiper.fixtures.find((fixture) => fixture.id === 'undriven')?.fails, ['test-1']);

    const rover = await $$benchmark.load({ root }, 'rover');

    assert.equal(rover.input.objectives.find((objective) => objective.id === 'distance')?.target, 5);

    await assert.rejects($$benchmark.load({ root }, 'missing'), /Unknown challenge/);
    await assert.rejects($$benchmark.load({ root: 'benchmarks' }, 'wiper'), /absolute/);
});

test('benchmark schemas reject incomplete failing fixtures and duplicate IDs', () => {

    const challenge = {
        id: 'demo',
        brief: 'Lift a load',
        input: {
            task: { requirements: 'Lift a load', simulation: { timeStep: 0.01, steps: 10, trackPartId: 'payload' } },
            environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
            objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
        },
        fixtures: [{ id: 'broken', design: 'design.ts', assembly: 'assembly.json', expect: 'fail' }],
    };

    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            input: { ...challenge.input, objectives: [], task: { requirements: 'Lift a load' } },
            tests: {
                seconds: 1,
                part: 'bob',
                driver: null,
                axis: 'z',
                unsupported: [],
                checks: [{ metric: 'travel', operator: 'atLeast', target: 1 }],
            },
            fixtures: [{ id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' }],
        }).success,
        true,
    );

    assert.equal(BenchmarkChallengeZod.safeParse(challenge).success, false);
    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            fixtures: [{ id: 'broken', design: 'design.ts', assembly: 'assembly.json', expect: 'fail', fails: ['missing'] }],
        }).success,
        false,
    );
    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            input: { ...challenge.input, task: { requirements: 'Lift a load' } },
            fixtures: [{ id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' }],
        }).success,
        false,
    );
    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            tests: {
                seconds: 1,
                part: 'payload',
                driver: null,
                axis: 'z',
                unsupported: [],
                checks: [{ metric: 'travel', operator: 'atLeast', target: 1 }],
            },
            fixtures: [{ id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' }],
        }).success,
        false,
    );
    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            input: { ...challenge.input, task: { requirements: 'Lift a load' } },
            tests: { seconds: 1, part: 'payload', driver: null, axis: 'z', unsupported: [], checks: [] },
            fixtures: [{ id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' }],
        }).success,
        false,
    );
    assert.equal(
        BenchmarkChallengeZod.safeParse({
            ...challenge,
            fixtures: [
                { id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' },
                { id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' },
            ],
        }).success,
        false,
    );
});

test('unknown benchmark fixtures fail before compilation', async (t) => {

    const directory = await mkdtemp(join(tmpdir(), 'bench-'));

    t.after(() => rm(directory, { recursive: true, force: true }));

    await mkdir(join(directory, 'demo'));
    await writeFile(
        join(directory, 'demo/challenge.json'),
        JSON.stringify({
            id: 'demo',
            brief: 'Lift a load',
            input: {
                task: { requirements: 'Lift a load', simulation: { timeStep: 0.01, steps: 10, trackPartId: 'bob' } },
                environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
            },
            fixtures: [{ id: 'working', design: 'design.ts', assembly: 'assembly.json', expect: 'pass' }],
        }),
    );

    await assert.rejects($$benchmark.run({ root: directory, challengeId: 'demo', fixtureId: 'missing', sandbox: $$harness.createSandbox() }), /Unknown fixture/);
});

test('fixture paths cannot escape the repository', async (t) => {

    const directory = await mkdtemp(join(tmpdir(), 'bench-'));

    t.after(() => rm(directory, { recursive: true, force: true }));

    await mkdir(join(directory, 'demo'));
    await writeFile(
        join(directory, 'demo/challenge.json'),
        JSON.stringify({
            id: 'demo',
            brief: 'Lift a load',
            input: {
                task: { requirements: 'Lift a load', simulation: { timeStep: 0.01, steps: 10, trackPartId: 'bob' } },
                environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
            },
            fixtures: [{ id: 'escape', design: '/etc/passwd', assembly: '../../../etc/passwd', expect: 'pass' }],
        }),
    );

    await assert.rejects($$benchmark.run({ root: directory, challengeId: 'demo', fixtureId: 'escape', sandbox: $$harness.createSandbox() }), /relative|escapes/);
});

test('working and broken benchmark fixtures match their frozen verdicts', { skip: process.env.CAD_INTEGRATION !== '1', timeout: 120000 }, async () => {

    const sandbox = $$harness.createSandbox();

    const results = await $$benchmark.runAll({ root, sandbox });

    assert.equal(results.length, 6);

    for (const result of results) assert.equal(result.matched, true, result.challengeId + '/' + result.fixtureId + ' ' + JSON.stringify(result.evaluation));

    const wiper = results.find((result) => result.challengeId === 'wiper' && result.fixtureId === 'undriven');

    assert.equal(wiper?.evaluation.passed, false);
    assert.equal(wiper?.evaluation.metrics.find((metric) => metric.metric === 'cycles')?.value, 0);

    const cycles = wiper?.evaluation.passed ? undefined : wiper?.evaluation.failures.find((failure) => failure.metric === 'cycles');

    assert.equal(cycles?.measured, 0);
    assert.equal(cycles?.expected, 3);
    assert.ok(cycles?.parts?.includes('rocker'));

    const rover = results.find((result) => result.challengeId === 'rover' && result.fixtureId === 'slow');

    assert.equal(rover?.evaluation.passed, false);
    assert.ok(rover?.evaluation.failures.some((failure) => failure.objectiveId === 'distance' || failure.objectiveId === 'platform'));

    const travel = rover?.evaluation.passed ? undefined : rover?.evaluation.failures.find((failure) => failure.objectiveId === 'platform');

    assert.equal(travel?.measured, 0);
    assert.ok(travel?.parts?.includes('chassis'));
});
