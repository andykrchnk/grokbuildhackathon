import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';

import { $$cad, $$cadExport, $$geometry } from '@repo/cad';
import { $$world, $$body, $$joint } from '@repo/physics';
import { $$evaluation, $$metrics } from '@repo/evaluation';
import {
    AssemblyDefinitionZod,
    TestPlanZod,
    DesignFormatError,
    ExperimentInputZod,
    ExperimentZod,
    ExperimentEventZod,
    NotImplementedError,
    QuaternionZod,
    MeshDataZod,
    type ExperimentEvent,
} from '@repo/types';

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
test('ensure creates a missing experiment once and never touches an existing directory', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'engineering-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const events: ExperimentEvent[] = [];

    const target = { root, experimentId: 'one', emit: (event: ExperimentEvent) => events.push(event) };

    const created = await Promise.all([$$experiment.ensure(target, input), $$experiment.ensure(target, input), $$experiment.ensure(target, input)]);

    assert.equal(created.filter(Boolean).length, 1);
    assert.deepEqual(
        events.map((event) => [event.type, event.experimentId]),
        [['experiment.created', 'one']],
    );
    assert.deepEqual(await $$experiment.get(target), ExperimentZod.parse({ ...input, id: 'one' }));

    await writeFile(join(root, 'one/workspace/design.ts'), 'edited');
    assert.equal(await $$experiment.ensure(target, { ...input, task: { requirements: 'Other' } }), false);
    assert.equal(await readFile(join(root, 'one/workspace/design.ts'), 'utf8'), 'edited');

    await mkdir(join(root, 'damaged'));
    assert.equal(await $$experiment.ensure({ root, experimentId: 'damaged' }, input), false);
    await assert.rejects($$experiment.ensure({ root, experimentId: '../two' }, input));
    assert.deepEqual((await readdir(root)).sort(), ['damaged', 'one']);
});
test('a removed experiment leaves the store whole and comes back unchanged', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'engineering-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'one' };

    const experiment = await $$experiment.create(target, input);

    await $$experiment.create({ root, experimentId: 'two' }, input);
    await writeFile(join(root, 'one/workspace/design.ts'), 'edited');

    assert.equal(await $$experiment.remove(target), true);
    assert.equal(await $$experiment.remove(target), false);
    await assert.rejects($$experiment.get(target), { code: 'ENOENT' });
    assert.deepEqual(
        (await $$experiment.list({ root })).map(({ id }) => id),
        ['two'],
    );
    assert.deepEqual(await $$experiment.recoverDrafts({ root }), []);

    assert.equal(await $$experiment.restore(target), true);
    assert.equal(await $$experiment.restore(target), false);
    assert.deepEqual(await $$experiment.get(target), experiment);
    assert.equal(await readFile(join(root, 'one/workspace/design.ts'), 'utf8'), 'edited');

    await assert.rejects($$experiment.remove({ root, experimentId: '../two' }));
    await assert.rejects($$experiment.restore({ root, experimentId: '../two' }));
});
test('an erased experiment is gone wherever it was, and the others stay', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'engineering-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'one' };

    assert.equal(await $$experiment.sizeOf(target), 0);
    await $$experiment.create({ root, experimentId: 'two' }, input);

    for (const isRemoved of [false, true]) {

        await $$experiment.create(target, input);
        await writeFile(join(root, 'one/workspace/design.ts'), 'x'.repeat(5000));

        const size = await $$experiment.sizeOf(target);

        assert.ok(size > 5000 && size < 10_000);

        if (isRemoved) await $$experiment.remove(target);

        assert.equal(await $$experiment.sizeOf(target), size);
        await $$experiment.erase(target);
        await $$experiment.erase(target);
        assert.equal(await $$experiment.sizeOf(target), 0);
        assert.equal(await $$experiment.restore(target), false);
    }

    assert.deepEqual(
        (await $$experiment.list({ root })).map(({ id }) => id),
        ['two'],
    );
    await assert.rejects($$experiment.erase({ root, experimentId: '../two' }));
    await assert.rejects($$experiment.erase({ root, experimentId: '' }));

    // What a server left that stopped while it made an experiment.
    await mkdir(join(root, 'staged-' + crypto.randomUUID()));
    await $$experiment.recoverDrafts({ root });
    assert.deepEqual((await readdir(root)).sort(), ['.trash', 'two']);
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

    // The large files are stored compressed. Those of older iterations are not, and open as well.
    const folder = join(root, 'lift/iterations/v1');

    assert.deepEqual((await readdir(folder)).sort(), ['artifacts', 'assembly.json.gz', 'evaluation.json', 'iteration.json', 'simulation.json.gz', 'source']);

    const read = (target: typeof workspace) => Promise.all([$$experiment.preview(target, 'v1'), $$experiment.replay(target, 'v1')]);

    const stored = await read(workspace);

    assert.deepEqual(stored[1], snapshot.simulation);

    const older = { ...workspace, root: join(root, '.older') };

    await mkdir(join(older.root, 'lift/iterations/v1'), { recursive: true });

    for (const name of ['assembly.json', 'simulation.json']) await writeFile(join(older.root, 'lift/iterations/v1', name), gunzipSync(await readFile(join(folder, name + '.gz'))));

    assert.deepEqual(await read(older), stored);
    // Each one is read with the targets it was judged by.
    assert.deepEqual(await $$experiment.getIterations(workspace), [{ ...snapshot.iteration, objectives: input.objectives }]);
});

test('wheel source round-trips and invalid edits preserve both files', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'wheel-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'wheel' };

    const signal = new AbortController().signal;

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const source = $$cad.validateSource({ design, assembly: JSON.parse(json) });

    for (const map of ['{ axle, wheel }', '{ axle: axle, wheel: wheel }']) {

        const nested = design.replace('return { axle, wheel }', 'const body = ' + map + '; return { body }');

        const normalized = $$cad.validateSource({ design: nested, assembly: source.assembly });

        assert.ok(normalized.design.includes('return ' + map));
        assert.deepEqual($$cad.validateSource(normalized), normalized);
    }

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

    assert.deepEqual($$cad.inspectDesign(result).warnings, []);

    const loose = structuredClone(result);

    const pin = loose.parts[0].mesh;

    const count = pin.vertices.length;

    pin.vertices.push(...pin.vertices.map((v) => ({ ...v, x: v.x + 0.05 })));

    for (const [a, b, c] of result.parts[0].mesh.triangles) pin.triangles.push([a + count, b + count, c + count]);
    assert.match($$cad.inspectDesign(loose).warnings.join(' '), /axle.*disconnected/);

    const displaced = structuredClone(result);

    displaced.parts[0].transform.position.z += 0.05;
    displaced.joints[0].frameA.position.z -= 0.05;
    assert.match($$cad.inspectDesign(displaced).warnings.join(' '), /bearing.*solid pin/);

    const misaligned = structuredClone(result);

    misaligned.parts[0].transform.position.x += 0.003;
    assert.match($$cad.inspectDesign(misaligned).warnings.join(' '), /anchors differ by 3.00 mm/);

    const noBore = structuredClone(result);

    noBore.parts[1].mesh = noBore.parts[0].mesh;
    assert.match($$cad.inspectDesign(noBore).warnings.join(' '), /through-bore/);

    const wheel = result.parts[1].mesh;

    assert.ok(wheel.triangles.length > 100);
    assert.ok(Math.abs(Math.max(...wheel.vertices.map((p) => Math.hypot(p.x, p.y))) - 0.04) < 0.00001);
    assert.ok(Math.abs(Math.max(...wheel.vertices.map((p) => p.z)) - 0.006) < 0.00001);
    await assert.rejects(sandbox.compile({ ...source, design: 'throw new Error("private diagnostic");\n' + design }, controller.signal), /private diagnostic/);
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

    const config = { runtime: await $$world.initialize(), design, environment: input.environment, config: { steps: 1200, timeStep: 1 / 120, trackPartId: 'bob' } };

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

    const period = $$metrics.calculate({ config: config.config, frames }).find((m) => m.metric === 'period');

    assert.ok(period && Math.abs(period.value - 1.825) < 0.02);

    const smallAnglePeriod = 2 * Math.PI * Math.sqrt(0.8 / 9.81);

    assert.ok(Math.abs((crossings[1] - crossings[0]) / 120 - smallAnglePeriod) < 0.06);
    assert.deepEqual($$body.getTransform(other, 'bob'), initial.bob);
    $$world.reset(world);
    assert.deepEqual($$world.step(world), frames[1]);
    $$world.dispose(world);
    assert.throws(() => $$world.step(world), /disposed/);
});

function vehiclePlan(requirements: string) {

    return $$harness.plan({ task: { requirements }, environment: input.environment, objectives: [] });
}

test('vehicle tests require a deadline and measure displacement and transient tilt and drift', () => {

    assert.deepEqual(vehiclePlan('Design a car that travels 5 metres').objectives, []);

    const plan = vehiclePlan('Build a rover that travels five metres in three seconds with drift under 0.5 m');

    assert.equal(plan.task.simulation?.steps, 360);
    assert.deepEqual(
        plan.objectives.map((o) => o.target),
        [5, 30, 0.5],
    );
    assert.equal($$harness.plan(plan), plan);

    const frames = [10, 13, 15].map((x, step) => ({
        step,
        measurements: [],
        transforms: { chassis: { position: { x, y: 0, z: step === 1 ? 1 : 0 }, rotation: { x: 0, y: 0, z: step === 1 ? 1 : 0, w: step === 1 ? 0 : 1 } } },
    }));

    const result = { config: { timeStep: 1, steps: 2, trackPartId: 'chassis' }, frames };

    const evaluation = $$evaluation.evaluate(result, plan.objectives);

    assert.ok(!evaluation.passed);
    assert.deepEqual(
        evaluation.failures.map((f) => f.objectiveId),
        ['upright', 'drift'],
    );
    assert.equal($$evaluation.evaluate(result, [{ ...plan.objectives[0], unit: 'cm' }]).passed, false);
    assert.throws(() => $$metrics.calculate({ ...result, frames: frames.slice(1) }), /Incomplete/);
});

test('only explicit 15-degree courses create the joined launch pad, incline and deck', () => {

    const prompt = 'Design a rover that travels 5 metres within 10 seconds';

    assert.deepEqual(
        vehiclePlan(prompt).environment.objects.map((o) => o.id),
        ['ground'],
    );
    assert.deepEqual(vehiclePlan(prompt + ' up a 20° ramp with tilt below 15°').objectives, []);

    const plan = vehiclePlan(prompt + ' up a 15-degree ramp');

    assert.deepEqual(vehiclePlan(prompt + ' up a 15° incline').environment, plan.environment);
    assert.deepEqual(
        plan.environment.objects.map((o) => o.id),
        ['ground', 'ramp', 'platform'],
    );
    assert.equal($$harness.plan(plan), plan);

    const [ground, incline, platform] = plan.environment.objects;

    function edge(object: typeof ground, side: number) {

        const { position, rotation } = object.transform;

        assert.equal(object.shape.type, 'box');

        const { x, y } = object.shape.size;

        const angle = 2 * Math.atan2(rotation.z, rotation.w);

        return {
            x: position.x + (side * x * Math.cos(angle) - y * Math.sin(angle)) / 2,
            y: position.y + (side * x * Math.sin(angle) + y * Math.cos(angle)) / 2,
        };
    }

    const start = edge(incline, -1);

    const end = edge(incline, 1);

    const left = edge(ground, 1);

    const right = edge(platform, -1);

    assert.ok(Math.hypot(start.x - left.x, start.y - left.y) < 1e-10);
    assert.ok(Math.hypot(end.x - right.x, end.y - right.y) < 1e-10);
    assert.ok(Math.abs(Math.atan2(end.y - start.y, end.x - start.x) - Math.PI / 12) < 1e-10);
});

test('rover must climb the ramp and finish in contact with the platform', { skip: process.env.CAD_INTEGRATION !== '1', timeout: 45000 }, async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'rover-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const plan = vehiclePlan('Drive a rover 5 m in 10 s up a 15° ramp');

    const targets = await Promise.all(
        [60, 120, 240].map(async (hz) => {

            const target = { root, experimentId: 'rover-' + hz, runtime: null };

            const config = { steps: hz * 10, timeStep: 1 / hz, trackPartId: 'chassis' };

            await $$experiment.create(target, { ...plan, task: { ...plan.task, simulation: config } });

            return { target, config };
        }),
    );

    const example = new URL('../../../examples/vehicle/', import.meta.url);

    const assembly = AssemblyDefinitionZod.parse(JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')));

    const design = await readFile(new URL('../ramp-rover/design.ts', example), 'utf8');

    const sandbox = $$harness.createSandbox();

    for (const speed of [-2, -10]) {

        for (const joint of assembly.joints) if (joint.type === 'revolute' && joint.motor) joint.motor.targetVelocity = speed;

        const source = $$cad.validateSource({ design, assembly });

        const candidate = await sandbox.compile(source);

        assert.deepEqual($$cad.inspectDesign(candidate).warnings, []);

        const distances: number[] = [];

        for (const { target, config } of targets) {

            const iteration = await $$harness.runIteration(target, config, { source, design: candidate });

            assert.equal(iteration.evaluation.passed, speed === -10);
            assert.deepEqual(await $$harness.evaluate(target, iteration.id), iteration.evaluation);

            const { frames } = await $$experiment.replay(target, iteration.id);

            assert.ok(frames.some((f) => f.environmentContacts?.includes('ramp')));
            assert.equal(Boolean(frames.at(-1)?.environmentContacts?.includes('platform')), speed === -10);

            const tilt = iteration.evaluation.metrics.find((m) => m.metric === 'maximumTilt');

            assert.ok(tilt && tilt.value > 14 && tilt.value < 30);

            const travel = iteration.evaluation.metrics.find((m) => m.metric === 'platformTravel');

            assert.ok(travel && (speed === -10 ? travel.value > 2 : travel.value === 0));

            const distance = iteration.evaluation.metrics.find((m) => m.metric === 'forwardDistance');

            assert.ok(distance);
            distances.push(distance.value);
            assert.deepEqual((await $$experiment.get(target)).environment, plan.environment);
        }

        assert.ok(Math.max(...distances) - Math.min(...distances) < 0.02);
    }
});

test(
    'a rover drawn in place, with the origin of its chassis on the ground, passes like the same rover drawn around its origin',
    { skip: process.env.CAD_INTEGRATION !== '1', timeout: 45000 },
    async (t) => {

        const root = await mkdtemp(join(tmpdir(), 'rover-'));

        t.after(() => rm(root, { recursive: true, force: true }));

        const example = new URL('../../../examples/vehicle/', import.meta.url);

        const assembly = AssemblyDefinitionZod.parse(JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')));

        const design = await readFile(new URL('../ramp-rover/design.ts', example), 'utf8');

        for (const joint of assembly.joints) if (joint.type === 'revolute' && joint.motor) joint.motor.targetVelocity = -10;

        const chassis = assembly.parts.find((part) => part.id === 'chassis')!;

        const height = chassis.transform.position.y;

        // The same machine: only the chassis is described from another point.
        const inPlace = structuredClone(assembly);

        inPlace.parts.find((part) => part.id === 'chassis')!.transform.position.y = 0;

        for (const joint of inPlace.joints) if (joint.partA === 'chassis') joint.frameA.position.y += height;

        const moved = design.replace('return { chassis, wheel };', `return { chassis: chassis.translate([0, ${height * 1000}, 0]), wheel };`);

        assert.notEqual(moved, design);

        const plan = vehiclePlan('Drive a rover 5 m in 10 s up a 15° ramp');

        const travels = await Promise.all(
            [
                { design, assembly },
                { design: moved, assembly: inPlace },
            ].map(async (input, index) => {

                const target = { root, experimentId: 'rover-' + index, runtime: null };

                await $$experiment.create(target, plan);

                const source = $$cad.validateSource(input);

                const { evaluation } = await $$harness.runIteration(target, plan.task.simulation!, { source, design: await $$harness.createSandbox().compile(source) });

                assert.equal(evaluation.passed, true);

                return evaluation.metrics.find((m) => m.metric === 'platformTravel')!.value;
            }),
        );

        assert.ok(travels[0] > 2 && Math.abs(travels[0] - travels[1]) < 0.1, travels.join(' and '));
    },
);

test('vehicle optimization retains the better source and replays each measured attempt', { skip: process.env.CAD_INTEGRATION !== '1', timeout: 45000 }, async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'vehicle-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'vehicle', runtime: null };

    const example = new URL('../../../examples/vehicle/', import.meta.url);

    const design = await readFile(new URL('design.ts', example), 'utf8');

    const assembly = AssemblyDefinitionZod.parse(JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')));

    await $$experiment.create(target, vehiclePlan('Drive a car 5 m in 3 s'));

    let firstSource = '';

    await $$harness.optimize(target, {
        signal: new AbortController().signal,
        compile: $$harness.createSandbox().compile,
        preview: () => {},
        progress: () => {},
        async edit(path, feedback, history) {

            if (history.length) assert.match(feedback, /forwardDistance measured/);

            if (history.length === 2) assert.equal(await readFile(join(path, 'assembly.json'), 'utf8'), firstSource);

            for (const joint of assembly.joints) if (joint.type === 'revolute' && joint.motor) joint.motor.targetVelocity = [-8, -4, -30][history.length];

            if (!history.length) firstSource = JSON.stringify(assembly);
            await writeFile(join(path, 'design.ts'), design);
            await writeFile(join(path, 'assembly.json'), JSON.stringify(assembly));
        },
    });

    const attempts = await $$experiment.getIterations(target);

    assert.deepEqual(
        attempts.map((a) => a.evaluation.passed),
        [false, false, true],
    );
    assert.equal((await $$experiment.preview(target)).iterationId, attempts[2].id);
    assert.equal((await $$experiment.preview(target, attempts[0].id)).iterationId, attempts[0].id);

    for (const { id, evaluation } of attempts) {

        assert.deepEqual(await $$harness.evaluate(target, id), evaluation);
        assert.ok(evaluation.metrics.some((m) => m.metric === 'motorTorque' && m.value > 0 && m.value <= 2.00001));
        assert.ok(evaluation.metrics.some((m) => m.metric === 'motorWork' && m.value > 0));
    }
});

test('compact car stays on course across output rates and finer solver steps', { skip: process.env.CAD_INTEGRATION !== '1', timeout: 30000 }, async () => {

    const example = new URL('../../../examples/compact-car/', import.meta.url);

    const design = await $$harness.createSandbox().compile(
        $$cad.validateSource({
            design: await readFile(new URL('design.ts', example), 'utf8'),
            assembly: JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')),
        }),
    );

    const runtime = await $$world.initialize();

    const { environment, objectives } = vehiclePlan('Drive a car 5 m in 3 s with drift under 0.5 m');

    const distances: number[] = [];

    const drifts = new Map<number, number>();

    for (const hz of [30, 60, 120, 240, 480, 500, 600, 960]) {

        const config = { steps: 3 * hz, timeStep: 1 / hz, trackPartId: 'chassis' };

        const world = $$world.create({ design, environment, runtime, config });

        try {

            const result = $$world.simulate(world);

            const evaluation = $$evaluation.evaluate(result, objectives);

            assert.equal(result.frames.length, config.steps + 1);
            assert.ok(evaluation.passed, hz + ' Hz: ' + JSON.stringify(evaluation));
            function value(name: string) {

                const metric = evaluation.metrics.find((m) => m.metric === name);

                assert.ok(metric);

                return metric.value;
            }

            distances.push(value('forwardDistance'));
            drifts.set(hz, value('lateralDrift'));
            assert.ok(value('maximumTilt') < 2);
            assert.ok(value('motorTorque') <= 0.080001);
            assert.ok(value('forwardDistance') <= 3 * 80 * 0.04);
        } finally {

            $$world.dispose(world);
        }
    }

    assert.ok(Math.max(...distances) - Math.min(...distances) < 0.05);

    // Nothing steers the car, so rounding alone moves it up to 0.3 m sideways over 8.7 m and a finer
    // step changes where it ends. Rates that share a solver step have to agree exactly.
    for (const hz of [30, 60, 120, 240]) assert.ok(Math.abs(drifts.get(hz)! - drifts.get(480)!) < 0.001);
});

test(
    'agent repairs floating hardware in the draft before publication and preserves the last good assembly on exhaustion',
    { skip: process.env.CAD_INTEGRATION !== '1', timeout: 20000 },
    async (t) => {

        const root = await mkdtemp(join(tmpdir(), 'repair-'));

        t.after(() => rm(root, { recursive: true, force: true }));

        const target = { root, experimentId: 'wheel', runtime: null };

        await $$experiment.create(target, input);

        const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

        const assembly = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

        const floating = design.replace('[0, 0, -20]', '[0, 0, 30]');

        assert.notEqual(floating, design);

        const progress: string[] = [];

        const options = {
            compile: $$harness.createSandbox().compile,
            signal: new AbortController().signal,
            preview: () => {},
            progress: (msg: string) => progress.push(msg),
            async edit(path: string, feedback: string) {

                if (feedback) {

                    assert.match(feedback, /bearing.*solid pin/);
                    assert.equal(await readFile(join(path, 'design.ts'), 'utf8'), floating);
                    await assert.rejects($$experiment.preview(target), { code: 'ENOENT' });
                }

                await writeFile(join(path, 'design.ts'), feedback ? design : floating);
                await writeFile(join(path, 'assembly.json'), assembly);
            },
        };

        assert.equal(await $$harness.design(target, options), true);
        assert.equal(progress.length, 1);

        const published = await $$experiment.preview(target);

        let attempts = 0;

        await assert.rejects(
            $$harness.design(target, {
                ...options,
                async edit(path) {

                    attempts++;
                    await writeFile(join(path, 'design.ts'), floating + '\n// attempt ' + attempts);
                },
            }),
            /bearing.*solid pin/,
        );
        assert.equal(attempts, 3);
        assert.deepEqual(await $$experiment.preview(target), published);
        assert.equal((await $$experiment.readSource(target)).design, design);
    },
);

test('generated tests reject unknown measurements, arbitrary code and incomplete rotary criteria', () => {

    const plan = { seconds: 10, part: 'output', driver: null, axis: 'z', unsupported: [], checks: [{ metric: 'travel', operator: 'atLeast', target: 2 }] };

    assert.ok(TestPlanZod.safeParse(plan).success);

    for (const invalid of [
        { seconds: 3000 },
        { script: 'return true' },
        { checks: [{ metric: 'madeUp', operator: 'atMost', target: 0 }] },
        { checks: [{ metric: 'cycles', operator: 'atLeast', target: 2 }] },
    ]) {

        assert.equal(TestPlanZod.safeParse({ ...plan, ...invalid }).success, false);
    }
});

test('loaded four-bar wiper completes three sweeps while its physical hinges stay aligned', { skip: process.env.CAD_INTEGRATION !== '1', timeout: 30000 }, async (t) => {

    const example = new URL('../../../examples/wiper/', import.meta.url);

    const design = await $$harness.createSandbox().compile(
        $$cad.validateSource({
            design: await readFile(new URL('design.ts', example), 'utf8'),
            assembly: JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')),
        }),
    );

    assert.deepEqual($$cad.inspectDesign(design).warnings, []);

    const runtime = await $$world.initialize();

    for (const hz of [60, 120]) {

        const world = $$world.create({ runtime, design, environment: input.environment, config: { steps: 4.8 * hz, timeStep: 1 / hz } });

        t.after(() => $$world.dispose(world));

        const simulation = $$world.simulate(world);

        const { frames } = simulation;

        const plan = TestPlanZod.parse({
            seconds: 4.8,
            part: 'rocker',
            driver: 'crank',
            axis: 'z',
            unsupported: [],
            checks: [
                { metric: 'sweep', operator: 'atLeast', target: 70 },
                { metric: 'cycles', operator: 'atLeast', target: 3 },
                { metric: 'returnError', operator: 'atMost', target: 3 },
                { metric: 'jointGap', operator: 'atMost', target: 0.5 },
                { metric: 'reverseTravel', operator: 'atMost', target: 1 },
            ],
        });

        const measured = $$metrics.measure(design, simulation, plan);

        for (const check of plan.checks) {

            const metric = measured.find((m) => m.metric === check.metric);

            assert.ok(metric, check.metric);
            assert.ok(check.operator === 'atLeast' ? metric.value >= check.target : metric.value <= check.target, JSON.stringify(metric));
        }

        const stuck = { ...simulation, frames: frames.map((frame) => ({ ...frame, transforms: { ...frame.transforms, rocker: frames[0].transforms.rocker } })) };

        const failed = $$metrics.measure(design, stuck, plan);

        assert.equal(failed.find((m) => m.metric === 'cycles')?.value, 0);
        assert.ok(failed.some((m) => m.metric === 'jointGap' && m.value > 0.5));

        let previous = 0;

        let angle = 0;

        let turns = 0;

        let min = 0;

        let max = 0;

        for (const { transforms, measurements } of frames) {

            const { crank, rocker } = transforms;

            const phase = 2 * Math.atan2(crank.rotation.z, crank.rotation.w);

            angle += Math.atan2(Math.sin(phase - previous), Math.cos(phase - previous));
            previous = phase;

            const sweep = (2 * Math.atan2(rocker.rotation.z, rocker.rotation.w) * 180) / Math.PI;

            min = Math.min(min, sweep);
            max = Math.max(max, sweep);

            if (angle >= 2 * Math.PI * (turns + 1)) {

                assert.ok(max - min >= 70);
                assert.ok(Math.abs(sweep) <= 3);
                turns++;
                min = max = sweep;
            }

            assert.ok(measurements.some((m) => m.metric === 'motorTorque' && m.value <= 0.300001));

            for (const joint of design.joints) {

                const [a, b] = [joint.partA, joint.partB].map((id, i) => {

                    const { position, rotation: q } = transforms[id];

                    const { x, y, z } = (i ? joint.frameB : joint.frameA).position;

                    return {
                        x: position.x + (1 - 2 * (q.y * q.y + q.z * q.z)) * x + 2 * (q.x * q.y - q.w * q.z) * y + 2 * (q.x * q.z + q.w * q.y) * z,
                        y: position.y + 2 * (q.x * q.y + q.w * q.z) * x + (1 - 2 * (q.x * q.x + q.z * q.z)) * y + 2 * (q.y * q.z - q.w * q.x) * z,
                        z: position.z + 2 * (q.x * q.z - q.w * q.y) * x + 2 * (q.y * q.z + q.w * q.x) * y + (1 - 2 * (q.x * q.x + q.y * q.y)) * z,
                    };
                });

                assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 0.0005, joint.id);
            }
        }

        assert.ok(turns >= 3);
    }
});

test('replays identify interfering parts without leaking contacts across worlds', async (t) => {

    const runtime = await $$world.initialize();

    const origin = { x: 0, y: 0, z: 0 };

    const components = ['plate', 'slider'].map((id) => ({ id, name: id, material: 'Steel' }));

    for (const distance of [0.95, 2]) {

        const design: import('@repo/types').CompiledDesign = {
            assembly: { name: 'Contact', groups: [{ name: 'Parts', components }] },
            joints: [],
            parts: components.map((component, index) => ({
                ...component,
                motion: index ? 'dynamic' : 'fixed',
                transform: { position: { ...origin, x: index * distance }, rotation: { ...origin, w: 1 } },
                material: { name: 'Steel', density: 7800, friction: 0.3 },
                mesh: { vertices: [origin, { ...origin, x: 1 }, { ...origin, y: 1 }], triangles: [[0, 1, 2]] },
                colliders: [{ type: 'box', size: { x: 1, y: 1, z: 1 } }],
            })),
        };

        const world = $$world.create({ runtime, design, environment: input.environment, config: { steps: 2, timeStep: 1 / 120 } });

        t.after(() => $$world.dispose(world));

        const result = $$world.simulate(world);

        $$world.reset(world);

        const steps: number[] = [];

        const streamed = await $$world.stream(world, async (frame) => {

            steps.push(frame.step);
        });

        assert.deepEqual(steps, [0, 2]);
        assert.deepEqual(streamed, result);
        assert.deepEqual(result.contactPairs, distance < 1 ? [['plate', 'slider']] : []);
    }
});

test('draft sketches accept bounded geometry and ignore broken, linked or unrelated files', async (t) => {

    const dir = await mkdtemp(join(tmpdir(), 'sketch-'));

    t.after(() => rm(dir, { recursive: true, force: true }));

    const part = { id: 'pin', name: 'Pin', shapes: [{ type: 'rod', from: [0, 0, 0], to: [0, 0, 10], radius: 2 }] };

    await writeFile(join(dir, 'preview-1.json'), JSON.stringify(part));
    await symlink(join(dir, 'preview-1.json'), join(dir, 'preview-2.json'));
    await writeFile(join(dir, 'preview-3.json'), JSON.stringify({ ...part, shapes: [{ ...part.shapes[0], radius: -2 }] }));
    await writeFile(join(dir, 'preview-4.json'), '{');
    await writeFile(join(dir, 'preview-99.json'), JSON.stringify(part));
    assert.deepEqual(await $$experiment.sketches(dir), [part]);
});

test('linkage shorthand expands millimetre hinges and optional motors into validated SI frames', async () => {

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const material = { name: 'Al', density: 2700, friction: 0.3 };

    const links = [
        ['axle', 'Axle', 'fixed', material],
        ['wheel', 'Wheel', 'dynamic', material],
    ];

    const hinge = ['drive', 'axle', 'wheel', [10, 0, -5], 'z'];

    const source = (joint: unknown[]) => $$cad.validateSource({ design, assembly: { version: 1, name: 'Wheel', links, hinges: [joint] } });

    const joint = source([...hinge, [3, 0.2]]).assembly.joints[0];

    assert.equal(joint.type, 'revolute');
    assert.deepEqual(joint.frameA.position, { x: 0.01, y: 0, z: -0.005 });
    assert.deepEqual(joint.frameA, joint.frameB);
    assert.deepEqual(joint.axis, { x: 0, y: 0, z: 1 });
    assert.deepEqual(joint.motor, { targetVelocity: 3, maxTorque: 0.2 });
    assert.equal('motor' in source(hinge).assembly.joints[0], false);
    assert.throws(() => source([...hinge, [1, -1]]), DesignFormatError);
    assert.throws(() => source(['bad', 'axle', 'missing', [0, 0, 0], 'z']), DesignFormatError);
});

test('only the final edit is scored if a live simulation starts on an earlier draft', { timeout: 60_000 }, async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'draft-physics-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'changes', runtime: null };

    await $$experiment.create(target, { ...input, objectives: [] });
    await $$experiment.freeze(target, { part: 'axle', axis: 'x', driver: null, seconds: 0.1, checks: [{ metric: 'width', operator: 'atLeast', target: 100 }], unsupported: [] });

    const design = await readFile(new URL('../../../examples/wheel/design.ts', import.meta.url), 'utf8');

    const json = await readFile(new URL('../../../examples/wheel/assembly.json', import.meta.url), 'utf8');

    const started = Promise.withResolvers<void>();

    let simulations = 0;

    await $$harness.optimize(target, {
        signal: new AbortController().signal,
        simulateDrafts: true,
        preview: () => {},
        progress: () => {},
        live: () => {

            simulations++;

            return async () => {

                started.resolve();
            };
        },
        async edit(dir) {

            await writeFile(join(dir, 'design.ts'), design);
            await writeFile(join(dir, 'assembly.json'), json);
            await started.promise;
            await writeFile(join(dir, 'design.ts'), design + '\n// wider');
        },
        async compile(source) {

            const width = source.design.includes('wider') ? 120 : 50;

            const raw = { vertices: [0, 0, 0, width, 0, 0, 0, 12, 0], triangles: [0, 1, 2] };

            const compiled = await $$cad.compileDesign({ run: async () => [raw, raw] }, source);

            return {
                ...compiled,
                joints: [],
                parts: compiled.parts.slice(0, 1),
                assembly: { name: 'Axle', groups: [{ name: 'Parts', components: [{ id: 'axle', name: 'Axle', material: 'Steel' }] }] },
            };
        },
    });

    const iterations = await $$experiment.getIterations(target);

    assert.equal(simulations, 2);
    assert.deepEqual(
        iterations.map((item) => item.evaluation.passed),
        [true],
    );
});

test('a tilt check tells the designer that only the transform counts as a lean', { timeout: 8000 }, async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'tilt-brief-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const lean = (15 * Math.PI) / 180;

    const upright = { x: 0, y: 0, z: 0, w: 1 };

    const leaning = { x: -Math.sin(lean / 2), y: 0, z: 0, w: Math.cos(lean / 2) };

    /** Designs a plate 90 mm high, first with the lean in the drawing and then with the lean in its transform. */
    async function briefs(experimentId: string, checks: { metric: 'maximumTilt' | 'width'; operator: 'atLeast' | 'atMost'; target: number }[]) {

        const target = { root, experimentId, runtime: null };

        const told: string[] = [];

        await $$experiment.create(target, { ...input, objectives: [] });
        await $$experiment.freeze(target, { part: 'plate', axis: 'z', driver: null, seconds: 0.1, checks, unsupported: [] });

        await $$harness.optimize(target, {
            signal: new AbortController().signal,
            preview: () => {},
            progress: () => {},
            async edit(dir, instructions) {

                const drawn = !told.length;

                told.push(instructions);

                const plate = {
                    id: 'plate',
                    name: 'Plate',
                    geometry: 'plate',
                    motion: 'fixed',
                    material: { name: 'PLA', density: 1240, friction: 0.35 },
                    transform: { position: { x: 0, y: 0, z: 0 }, rotation: drawn ? upright : leaning },
                };

                const box = 'makeBox([-40, 0, 0], [40, 90, 5])' + (drawn ? '.rotate(-15, [0, 0, 0], [1, 0, 0])' : '');

                await writeFile(join(dir, 'design.ts'), 'import { makeBox } from "replicad";\nexport function design() {\n  const plate = ' + box + ';\n  return { plate };\n}\n');
                await writeFile(join(dir, 'assembly.json'), JSON.stringify({ version: 1, name: 'Stand', parts: [plate], joints: [] }));
            },
            compile(source) {

                const angle = source.design.includes('.rotate(') ? lean : 0;

                const raw = { vertices: [0, 0, 0, 80, 0, 0, 0, 90 * Math.cos(angle), -90 * Math.sin(angle)], triangles: [0, 1, 2] };

                return $$cad.compileDesign({ run: async () => [raw] }, source);
            },
        });

        const iterations = await $$experiment.getIterations(target);

        return { told, tilts: iterations.map(({ evaluation }) => Math.round(evaluation.metrics.find((m) => m.metric === 'maximumTilt')?.value ?? NaN)) };
    }

    const checked = await briefs('leaning', [
        { metric: 'maximumTilt', operator: 'atLeast', target: 14 },
        { metric: 'maximumTilt', operator: 'atMost', target: 16 },
    ]);

    // The same plate in the finished model, measured once from the drawing and once from the transform.
    assert.deepEqual(checked.tilts, [0, 15]);

    // Known before the first attempt, and again with every correction.
    assert.equal(checked.told.length, 2);

    for (const instructions of checked.told) {

        assert.match(instructions, /maximumTilt is .*only from the rotation in its transform/);
        assert.match(instructions, /a lean drawn in design\.ts measures 0/);
        assert.match(instructions, /specialist/);
    }

    // Other designs may still be drawn in their assembled pose.
    const unchecked = await briefs('wide', [{ metric: 'width', operator: 'atLeast', target: 70 }]);

    assert.equal(unchecked.told.length, 1);
    assert.doesNotMatch(unchecked.told[0], /maximumTilt|lean/);
});

test('a watched simulation shows its frames in order and keeps all of them', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'live-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'watched', runtime: null };

    await $$experiment.create(target, input);

    const example = new URL('../../../examples/wheel/', import.meta.url);

    const source = $$cad.validateSource({
        design: await readFile(new URL('design.ts', example), 'utf8'),
        assembly: JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')),
    });

    const box = { vertices: [0, 0, 0, 40, 0, 0, 0, 12, 0, 0, 0, 12], triangles: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };

    const design = await $$cad.compileDesign({ run: async () => [box, box] }, source);

    const shown: number[] = [];

    // Each frame takes a moment to show, so the calculation is done long before the last one.
    const watch = (last: number) => () => async (frame: { step: number }) => {

        await new Promise((resolve) => setTimeout(resolve, 1));

        if (frame.step > last) throw new Error('closed');
        shown.push(frame.step);
    };

    const config = { timeStep: 1 / 120, steps: 118 };

    const { id } = await $$harness.runIteration(target, config, { source, design, live: watch(Infinity) });

    assert.deepEqual(shown, [...Array.from({ length: 30 }, (_, i) => i * 4), 118]);
    assert.deepEqual(
        (await $$experiment.replay(target, id)).frames.map(({ step }) => step),
        Array.from({ length: 119 }, (_, i) => i),
    );

    // When nobody can watch any more, the rest is not computed.
    shown.length = 0;
    await assert.rejects($$harness.runIteration(target, config, { source, design, live: watch(8) }), /closed/);
    assert.deepEqual(shown, [0, 4, 8]);
});

test('review bindings must cover every frozen check and cannot edit targets or invent parts', () => {

    const plan = TestPlanZod.parse({
        seconds: 1,
        axis: 'x',
        part: 'output',
        driver: null,
        unsupported: ['fatigue'],
        checks: [
            { metric: 'width', operator: 'atLeast', target: 100 },
            { metric: 'height', operator: 'atMost', target: 30 },
        ],
    });

    const design = { parts: [{ id: 'axle' }] };

    const binding = { part: 'axle', driver: null, covered: ['test-0', 'test-1'] };

    assert.deepEqual($$harness.validateBinding(plan, design, binding), binding);

    for (const override of [{ part: 'missing' }, { covered: ['test-0'] }, { covered: ['test-0', 'test-0'] }, { target: 0 }, { driver: 'axle' }, { unsupported: [] }]) {

        assert.throws(() => $$harness.validateBinding(plan, design, { ...binding, ...override }), DesignFormatError);
    }
});
