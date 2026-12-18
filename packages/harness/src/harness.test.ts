import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { $$cad, $$cadExport, $$geometry } from '@repo/cad';
import { $$world, $$body, $$joint } from '@repo/physics';
import { $$evaluation, $$metrics } from '@repo/evaluation';
import { DesignFormatError, ExperimentInputZod, ExperimentEventZod, NotImplementedError, QuaternionZod, MeshDataZod, type ExperimentEvent } from '@repo/types';

import { $$experiment, $$viewport, $$artifact, $$harness } from './index.ts';

const input = ExperimentInputZod.parse({
    task: { requirements: 'Lift a load' },
    environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
    objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
});

test('experiment roots are exclusive and frozen criteria stay outside editable source', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'engineering-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const events: ExperimentEvent[] = [];

    const first = { root, experimentId: 'one', emit: (event: ExperimentEvent) => events.push(event) };

    const second = { root, experimentId: 'two' };

    const experiment = await $$experiment.create(first, input);

    await $$experiment.create(second, input);
    assert.equal((await $$experiment.list({ root })).length, 2);
    assert.equal(ExperimentEventZod.parse(JSON.parse(JSON.stringify(events[0]))).type, 'experiment.created');
    assert.ok(Object.isFrozen(experiment.objectives) && Object.isFrozen(experiment.objectives[0]));
    await assert.rejects($$experiment.create(first, input), { code: 'EEXIST' });
    await assert.rejects($$experiment.get({ ...first, experimentId: '../two' }));
    await writeFile(join(root, 'one/workspace/design.ts'), 'throw new Error()');
    assert.equal(await readFile(join(root, 'two/workspace/design.ts'), 'utf8'), '');
    assert.deepEqual(await $$experiment.get(first), experiment);
    assert.deepEqual(await $$experiment.getIterations(first), []);

    const path = join(root, 'one/iterations/v1');

    await mkdir(path);
    await writeFile(join(path, 'iteration.json'), JSON.stringify({ id: 'v1', experimentId: 'two', createdAt: new Date().toISOString() }));
    await assert.rejects($$experiment.getIterations(first), /identity mismatch/);
    await symlink(join(root, 'two'), join(root, 'alias'));
    await assert.rejects($$experiment.get({ ...first, experimentId: 'alias' }));
});
test('viewport commands are serializable and screenshots can be unavailable', async () => {

    const events: ExperimentEvent[] = [];

    const viewport = {
        experimentId: 'one',
        send: async (event: ExperimentEvent) => {

            events.push(event);
        },
    };

    await $$viewport.focus(viewport, 'arm');
    assert.equal(ExperimentEventZod.parse(events[0]).type, 'viewport.focus');
    assert.deepEqual(await $$viewport.captureScreenshot(viewport), { type: 'unavailable' });
});
test('invalid rotations and mesh indices are rejected', () => {

    const origin = { x: 0, y: 0, z: 0 };

    assert.equal(QuaternionZod.safeParse({ ...origin, w: 0 }).success, false);
    assert.equal(MeshDataZod.safeParse({ vertices: [origin, origin, origin], triangles: [[0, 1, 3]] }).success, false);
});
test('headless public models load without native engines and fail explicitly', async () => {

    for (const model of [$$cad, $$cadExport, $$geometry, $$world, $$body, $$joint, $$evaluation, $$metrics, $$artifact, $$harness]) {

        for (const method of Object.values(model)) assert.equal(typeof method, 'function');
    }

    assert.equal(typeof $$cad.initialize().run, 'function');
    assert.ok((await $$world.initialize()).version);
    await assert.rejects($$harness.build({ root: tmpdir(), experimentId: 'one', runtime: null }), NotImplementedError);
});

test('only one concurrent publisher can commit an iteration ID', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'snapshots-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const workspace = { root, experimentId: 'lift' };

    await $$experiment.create(workspace, input);

    const component = { id: 'plate', name: 'Plate', material: 'Aluminum' };

    const origin = { x: 0, y: 0, z: 0 };

    const snapshot = {
        iteration: {
            id: 'v1',
            experimentId: 'lift',
            createdAt: new Date().toISOString(),
            evaluation: { passed: false, metrics: [], failures: [{ objectiveId: 'lift', reason: 'No motion' }] },
        },
        source: {
            design: 'import { makeBox } from "replicad"; export function design(){return {plate:makeBox([0,0,0],[1000,1000,1000])}}',
            assembly: {
                version: 1,
                name: 'Platform',
                joints: [],
                parts: [
                    {
                        ...component,
                        geometry: 'plate',
                        material: { name: component.material, density: 2700, friction: 0.3 },
                        motion: 'fixed',
                        transform: { position: origin, rotation: { ...origin, w: 1 } },
                    },
                ],
            },
        },
        design: {
            assembly: { name: 'Platform', groups: [{ name: 'Base', components: [component] }] },
            joints: [],
            parts: [
                {
                    ...component,
                    material: { name: component.material, density: 2700, friction: 0.3 },
                    motion: 'fixed',
                    transform: { position: origin, rotation: { ...origin, w: 1 } },
                    colliders: [{ type: 'box', size: { x: 1, y: 1, z: 1 } }],
                    mesh: { vertices: [origin, { ...origin, x: 1 }, { ...origin, y: 1 }], triangles: [[0, 1, 2]] },
                },
            ],
        },
        simulation: { config: { timeStep: 0.01, steps: 1 }, frames: [] },
    } satisfies import('@repo/types').IterationSnapshot;

    const attempts = await Promise.allSettled([$$experiment.saveIteration(workspace, snapshot), $$experiment.saveIteration(workspace, snapshot)]);

    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);

    const original = snapshot.source.design;

    snapshot.source.design += '\n// changed';
    await assert.rejects($$experiment.saveIteration(workspace, snapshot));
    assert.equal(await readFile(join(root, 'lift/iterations/v1/source/design.ts'), 'utf8'), original);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'lift/iterations/v1/source/assembly.json'), 'utf8')), snapshot.source.assembly);
    assert.deepEqual(await $$experiment.getIterations(workspace), [snapshot.iteration]);
});

test('wheel source round-trips and invalid edits preserve both files', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'wheel-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'wheel' };

    const signal = new AbortController().signal;

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const source = $$cad.validateSource({ design, assembly: JSON.parse(json) });

    const { parts, joints } = source.assembly;

    assert.deepEqual(
        parts.map((p) => p.geometry),
        ['axle', 'wheel'],
    );
    assert.equal(joints[0].type, 'revolute');
    await $$experiment.create(target, input);
    await $$experiment.edit(
        target,
        async (dir) => {

            await writeFile(join(dir, 'design.ts'), design);
            await writeFile(join(dir, 'assembly.json'), json);
        },
        signal,
    );
    assert.deepEqual(await $$experiment.readSource(target), source);

    for (const [code, assembly] of [
        ['export function design( {', json],
        ['export function design() { return { axle, wheel }; }', json],
        ['export function design() { return { axle: missing, wheel: missing }; }', json],
        [design.replace('return { axle, wheel }', 'if (true) return {}; return { axle, wheel }'), json],
        ['import "node:fs";' + design, json],
        ['void import("node:fs");' + design, json],
        ['export default function design(){return {wheel,axle}}', json],
        [design.replace('return { axle, wheel }', 'return { axle }'), json],
        [design + '\n// bad JSON', '{'],
    ]) {

        await assert.rejects(
            $$experiment.edit(
                target,
                async (dir) => {

                    await writeFile(join(dir, 'design.ts'), code);
                    await writeFile(join(dir, 'assembly.json'), assembly);
                },
                signal,
            ),
            /design.ts|assembly.json/,
        );
        assert.deepEqual(await $$experiment.readSource(target), source);
    }

    for (const patch of [
        { version: 2 },
        { parts: [parts[0], parts[0]] },
        { parts: [{ ...parts[0], mesh: {} }, parts[1]] },
        { joints: [joints[0], joints[0]] },
        { joints: [{ ...joints[0], partB: 'missing' }] },
        { joints: [{ ...joints[0], partB: joints[0].partA }] },
        { joints: [{ ...joints[0], axis: { x: 0, y: 0, z: 0 } }] },
        { joints: [{ ...joints[0], type: 'fixed' }] },
    ])
        assert.throws(() => $$cad.validateSource({ design, assembly: { ...source.assembly, ...patch } }), /assembly.json/);
});

test('legacy assembly placeholders migrate without overwriting existing code', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'legacy-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'legacy' };

    await $$experiment.create(target, input);

    const dir = join(root, 'legacy', 'workspace');

    const legacy = join(dir, 'assembly.ts');

    const json = join(dir, 'assembly.json');

    const signal = new AbortController().signal;

    await rm(json);

    const old = 'export const assembly = {}';

    await writeFile(legacy, old);
    await assert.rejects(
        $$experiment.edit(target, async () => assert.fail('provider must not run'), signal),
        /Convert the existing assembly.ts/,
    );
    assert.equal(await readFile(legacy, 'utf8'), old);
    await assert.rejects(readFile(json), { code: 'ENOENT' });
    await writeFile(legacy, '');
    await $$experiment.edit(
        target,
        async (path) => {

            assert.equal(JSON.parse(await readFile(join(path, 'assembly.json'), 'utf8')), null);
            await assert.rejects(readFile(join(path, 'assembly.ts')), { code: 'ENOENT' });
        },
        signal,
    );
    assert.equal(JSON.parse(await readFile(json, 'utf8')), null);
});

test('CAD converts local coordinates once, rejects invalid output and preserves the last good build', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'cad-build-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'wheel' };

    const signal = new AbortController().signal;

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const raw = { vertices: [0, 0, 0, 40, 0, 0, 0, 12, 0], triangles: [0, 1, 2] };

    const runtime = {
        async run(text: string, keys: string[]) {

            assert.equal(text, design);
            assert.deepEqual(keys, ['axle', 'wheel']);

            return [raw, raw];
        },
    };

    assert.throws(() => $$geometry.generateMesh({ ...raw, triangles: [0, 1, 3] }));
    assert.throws(() => $$geometry.generateMesh({ ...raw, vertices: [0, 0, NaN] }));
    await $$experiment.create(target, input);

    const changed = await $$experiment.edit(
        target,
        async (dir) => {

            await writeFile(join(dir, 'design.ts'), design);
            await writeFile(join(dir, 'assembly.json'), json);
        },
        signal,
        (source) => $$cad.compileDesign(runtime, source),
    );

    assert.equal(changed, true);

    const preview = await $$experiment.preview(target);

    assert.equal(preview.parts[0].mesh.vertices[1].x, 0.04);
    assert.equal(preview.parts[0].mesh.vertices[2].y, 0.012);
    assert.equal('colliders' in preview.parts[0], false);
    assert.deepEqual(
        preview.assembly.groups[0].components.map((part) => part.id),
        ['axle', 'wheel'],
    );
    await assert.rejects(
        $$experiment.edit(
            target,
            (dir) => writeFile(join(dir, 'design.ts'), design + '\n// revision'),
            signal,
            async () => {

                throw new Error('kernel failed');
            },
        ),
        /kernel failed/,
    );
    assert.deepEqual(await $$experiment.preview(target), preview);
    assert.equal((await $$experiment.readSource(target)).design, design);
    assert.equal(
        await $$experiment.edit(
            target,
            async () => {},
            signal,
            async () => assert.fail('Unchanged files should not rebuild'),
        ),
        false,
    );
});

test('Replicad sandbox builds the reference wheel and rejects failed CAD programs', { skip: process.env.CAD_INTEGRATION !== '1' }, async () => {

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const source = $$cad.validateSource({ design, assembly: JSON.parse(json) });

    const sandbox = $$harness.createSandbox();

    const controller = new AbortController();

    sandbox.prewarm?.(controller.signal);
    sandbox.prewarm?.(controller.signal);

    const result = await sandbox.compile(source, controller.signal);

    assert.deepEqual(
        result.parts.map((part) => part.id),
        ['axle', 'wheel'],
    );

    const wheel = result.parts[1].mesh;

    assert.ok(wheel.triangles.length > 100);
    assert.ok(Math.abs(Math.max(...wheel.vertices.map((p) => Math.hypot(p.x, p.y))) - 0.04) < 0.00001);
    assert.ok(Math.abs(Math.max(...wheel.vertices.map((p) => p.z)) - 0.006) < 0.00001);
    await assert.rejects(sandbox.compile({ ...source, design: 'throw new Error("private diagnostic");\n' + design }, controller.signal), /Replicad could not build/);
});

test('live CAD skips incomplete edits, keeps good drafts isolated and reuses the final mesh', { timeout: 8000 }, async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'live-cad-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'wheel' };

    await $$experiment.create(target, input);

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const raw = { vertices: [0, 0, 0, 40, 0, 0, 0, 12, 0], triangles: [0, 1, 2] };

    const first = Promise.withResolvers<void>();

    const second = Promise.withResolvers<void>();

    const failed = Promise.withResolvers<void>();

    const seen: string[] = [];

    let builds = 0;

    await $$experiment.edit(
        target,
        async (dir) => {

            await writeFile(join(dir, 'design.ts'), design);
            await writeFile(join(dir, 'assembly.json'), json);
            await first.promise;
            await assert.rejects($$experiment.preview(target), { code: 'ENOENT' });
            await writeFile(join(dir, 'assembly.json'), '{');
            await new Promise((resolve) => setTimeout(resolve, 600));
            await writeFile(join(dir, 'assembly.json'), json.replace('Wheel and axle', 'Invalid'));
            await failed.promise;
            assert.deepEqual(seen, ['Wheel and axle']);
            await writeFile(join(dir, 'assembly.json'), json.replace('Wheel and axle', 'Updated'));
            await second.promise;
            assert.equal(await readFile(join(root, 'wheel/workspace/design.ts'), 'utf8'), '');
        },
        new AbortController().signal,
        async (source) => {

            builds++;

            if (source.assembly.name === 'Invalid') {

                failed.resolve();
                throw new DesignFormatError('Invalid draft');
            }

            return $$cad.compileDesign({ run: async () => [raw, raw] }, source);
        },
        (model) => {

            seen.push(model.assembly.name);

            if (seen.length === 1) first.resolve();
            else second.resolve();
        },
    );
    assert.equal(builds, 3);
    assert.deepEqual(seen, ['Wheel and axle', 'Updated']);
    assert.equal((await $$experiment.preview(target)).assembly.name, 'Updated');
});

test('Rapier swings the CAD pendulum around a stationary pivot and resets independently', { skip: process.env.CAD_INTEGRATION !== '1' }, async (t) => {

    const example = new URL('../../../examples/pendulum/', import.meta.url);

    const source = $$cad.validateSource({
        design: await readFile(new URL('design.ts', example), 'utf8'),
        assembly: JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')),
    });

    const design = await $$harness.createSandbox().compile(source);

    const config = { runtime: await $$world.initialize(), design, environment: input.environment, config: { steps: 1200, timeStep: 1 / 120 } };

    const world = $$world.create(config);

    const other = $$world.create(config);

    t.after(() => {

        $$world.dispose(world);
        $$world.dispose(other);
    });

    const { frames } = $$world.simulate(world);

    assert.equal(frames.length, 1201);

    const initial = frames[0].transforms;

    const crossings: number[] = [];

    for (const { step, transforms } of frames) {

        const { x, y, z } = transforms.bob.position;

        assert.deepEqual(transforms.stand, initial.stand);
        assert.ok(Math.abs(Math.hypot(x, y - 1.04, z) - 0.8) < 0.002);

        if (step && frames[step - 1].transforms.bob.position.x > 0 && x <= 0) crossings.push(step);
    }

    assert.ok(frames[110].transforms.bob.position.x < -0.38);
    assert.ok(crossings.length >= 5);

    const smallAnglePeriod = 2 * Math.PI * Math.sqrt(0.8 / 9.81);

    assert.ok(Math.abs((crossings[1] - crossings[0]) / 120 - smallAnglePeriod) < 0.06);
    assert.deepEqual($$body.getTransform(other, 'bob'), initial.bob);
    $$world.reset(world);
    assert.deepEqual($$world.step(world), frames[1]);
    $$world.dispose(world);
    assert.throws(() => $$world.step(world), /disposed/);
});
