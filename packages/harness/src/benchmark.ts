import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';

import { $$cad } from '@repo/cad';
import { $$evaluation, $$metrics } from '@repo/evaluation';
import { $$world } from '@repo/physics';
import {
    BenchmarkChallengeZod,
    BenchmarkRunZod,
    DesignFormatError,
    IdentifierZod,
    SimulationResultZod,
    testUnits,
    type BenchmarkChallenge,
    type BenchmarkFixture,
    type BenchmarkRun,
    type EvaluationResult,
    type Objectives,
    type SimulationConfig,
} from '@repo/types';

import { platformTravel, validateVehicle } from './requirements.ts';

import type { DesignSandbox } from './harness.ts';

export class BenchmarkInputError extends DesignFormatError {
    constructor(message: string) {

        super(message);
        this.name = 'BenchmarkInputError';
    }
}

export interface BenchmarkRoot {
    root: string;
}

function challengeDirectory({ root }: BenchmarkRoot, challengeId: string) {

    if (!isAbsolute(root)) throw new Error('An absolute benchmarks root is required');

    return join(root, IdentifierZod.parse(challengeId));
}

function fixtureFile(root: string, directory: string, relative: string) {

    if (isAbsolute(relative)) throw new BenchmarkInputError('Fixture paths must be relative');

    const resolved = resolve(directory, relative);

    const repo = resolve(root, '..');

    if (resolved !== repo && !resolved.startsWith(repo + sep)) throw new BenchmarkInputError('Fixture path escapes the repository');

    return resolved;
}

async function readJson(path: string): Promise<unknown> {

    try {

        return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {

        if (error instanceof SyntaxError) throw new BenchmarkInputError('Invalid JSON in ' + path);

        throw error;
    }
}

function objectivesFor(challenge: BenchmarkChallenge): Objectives {

    if (challenge.input.objectives.length) return challenge.input.objectives;

    return challenge.tests!.checks.map((check, index) => ({ ...check, id: 'test-' + index, unit: testUnits[check.metric] }));
}

function configFor(challenge: BenchmarkChallenge): SimulationConfig {

    if (challenge.input.task.simulation) return challenge.input.task.simulation;

    const tests = challenge.tests;

    if (!tests) throw new DesignFormatError('Challenge is missing a simulation config');

    return { timeStep: 1 / 120, steps: Math.round(tests.seconds * 120), trackPartId: tests.part };
}

async function load({ root }: BenchmarkRoot, challengeId: string): Promise<BenchmarkChallenge> {

    try {

        const challenge = BenchmarkChallengeZod.parse(await readJson(join(challengeDirectory({ root }, challengeId), 'challenge.json')));

        if (challenge.id !== challengeId) throw new BenchmarkInputError('Challenge ID does not match its directory');

        return challenge;
    } catch (error) {

        if (error instanceof DesignFormatError) throw error;

        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new BenchmarkInputError('Unknown challenge ' + challengeId);

        throw error;
    }
}

async function list({ root }: BenchmarkRoot): Promise<string[]> {

    if (!isAbsolute(root)) throw new Error('An absolute benchmarks root is required');

    const entries = await readdir(root, { withFileTypes: true });

    const ids: string[] = [];

    for (const entry of entries) {

        if (!entry.isDirectory()) continue;

        try {

            await readFile(join(root, entry.name, 'challenge.json'));
            ids.push(entry.name);
        } catch (error) {

            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
        }
    }

    return ids.sort();
}

function matched(fixture: BenchmarkFixture, evaluation: EvaluationResult) {

    if (fixture.expect === 'pass') return evaluation.passed;

    if (evaluation.passed) return false;

    return fixture.fails!.every((id) => evaluation.failures.some((failure) => failure.objectiveId === id));
}

async function run({ root, challengeId, fixtureId, sandbox }: BenchmarkRoot & { challengeId: string; fixtureId: string; sandbox: DesignSandbox }): Promise<BenchmarkRun> {

    const challenge = await load({ root }, challengeId);

    const fixture = challenge.fixtures.find((item) => item.id === fixtureId);

    if (!fixture) throw new BenchmarkInputError('Unknown fixture ' + fixtureId);

    const directory = challengeDirectory({ root }, challengeId);

    const source = $$cad.validateSource({
        design: await readFile(fixtureFile(root, directory, fixture.design), 'utf8'),
        assembly: await readJson(fixtureFile(root, directory, fixture.assembly)),
    });

    const design = await sandbox.compile(source, undefined, challenge.input.environment.objects);

    const config = configFor(challenge);

    if (config.trackPartId && !design.parts.some((part) => part.id === config.trackPartId)) throw new DesignFormatError('Missing tracked part ' + config.trackPartId);

    if (!challenge.tests && config.trackPartId === 'chassis') {

        const ramp = challenge.input.objectives.some((objective) => objective.metric === 'platformTravel');

        validateVehicle(design, { ramp, width: challenge.input.environment.objects[0]?.shape.type === 'box' ? challenge.input.environment.objects[0].shape.size.z : 3 });
    }

    if (config.steps > 12000 || (config.steps + 1) * design.parts.length > 60000 || design.joints.length > 256)
        throw new DesignFormatError('Simulation exceeds the playback budget.');

    const runtime = await $$world.initialize();

    const world = $$world.create({ runtime, design, environment: challenge.input.environment, config });

    try {

        const simulation = SimulationResultZod.parse($$world.simulate(world));

        if (challenge.input.objectives.some((objective) => objective.metric === 'platformTravel'))
            simulation.frames[simulation.frames.length - 1].measurements.push({
                metric: 'platformTravel',
                value: platformTravel(simulation, challenge.input.environment.objects),
                unit: 'm',
            });

        if (challenge.tests) simulation.frames[simulation.frames.length - 1].measurements.push(...$$metrics.measure(design, simulation, challenge.tests));

        const evaluation = $$evaluation.evaluate(simulation, objectivesFor(challenge), {
            tests: challenge.tests,
        });

        return BenchmarkRunZod.parse({
            challengeId: challenge.id,
            fixtureId: fixture.id,
            expect: fixture.expect,
            matched: matched(fixture, evaluation),
            evaluation,
        });
    } finally {

        $$world.dispose(world);
    }
}

async function runAll({ root, sandbox }: BenchmarkRoot & { sandbox: DesignSandbox }): Promise<BenchmarkRun[]> {

    const challengeIds = await list({ root });

    if (!challengeIds.length) throw new BenchmarkInputError('No benchmark challenges found');

    const results: BenchmarkRun[] = [];

    for (const challengeId of challengeIds) {

        const challenge = await load({ root }, challengeId);

        for (const fixture of challenge.fixtures) results.push(await run({ root, challengeId, fixtureId: fixture.id, sandbox }));
    }

    return results;
}

export const $$benchmark = { load, list, run, runAll } as const;
