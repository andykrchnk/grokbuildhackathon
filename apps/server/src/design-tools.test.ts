import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$experiment, $$harness } from '@repo/harness';
import type { DesignPreview, ExperimentEvent, SimulationFrame } from '@repo/types';

import { createDesignTools } from './design-tools.ts';

// Builds and simulates the reference wheel with the real CAD runner and physics engine.
process.env.CAD_RUNTIME ??= 'process';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const root = await mkdtemp(join(tmpdir(), 'design-tools-'));

afterAll(() => rm(root, { recursive: true, force: true }));

async function setup() {

    const workspace = await mkdtemp(join(root, 'workspace-'));

    await writeFile(join(workspace, 'design.ts'), await readFile(new URL('design.ts', reference), 'utf8'));
    await writeFile(join(workspace, 'assembly.json'), await readFile(new URL('assembly.json', reference), 'utf8'));

    const events: ExperimentEvent[] = [];

    const experimentId = crypto.randomUUID();

    const target = { root, experimentId, emit: (event: ExperimentEvent) => void events.push(event) };

    await $$experiment.create(target, { task: { requirements: 'Spin a wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const published: DesignPreview[] = [];

    const played: SimulationFrame[] = [];

    const tools = createDesignTools({
        target,
        workspace,
        compile: $$harness.createSandbox().compile,
        publish: (model) => void published.push(model),
        play: (model) => {

            published.push(model);

            return async (frame) => void played.push(frame);
        },
        exclusive: (change) => change(),
    });

    const call = (name: string, input: unknown) => tools.find((tool) => tool.name === name)!.run(input, new AbortController().signal);

    return { workspace, events, published, played, call, target };
}

test('check_design compiles the draft, refreshes the viewport and lists parts', async () => {

    const { call, published } = await setup();

    const result = await call('check_design', {});

    expect(result.isError).toBeUndefined();

    const summary = JSON.parse(result.text);

    expect(summary.parts.map((part: { id: string }) => part.id).sort()).toEqual(['axle', 'wheel']);
    expect(summary.parts.every((part: { sizeMm: number[] }) => part.sizeMm.every((value) => value > 0))).toBe(true);
    expect(published).toHaveLength(1);
}, 60000);

test('run_simulation measures motion and plays it in the viewport', async () => {

    const { call, played } = await setup();

    const result = await call('run_simulation', { seconds: 1, part: 'wheel', axis: 'z', driver: null });

    expect(result.isError).toBeUndefined();

    const summary = JSON.parse(result.text);

    expect(summary.seconds).toBe(1);
    expect(summary.motion.map((item: { part: string }) => item.part)).toEqual(['wheel']);
    expect(summary.metrics.some((metric: { metric: string }) => metric.metric === 'sweep')).toBe(true);

    await Bun.sleep(50);
    expect(played.length).toBeGreaterThan(0);
}, 60000);

test('tools report broken files and invalid input to the model instead of failing the turn', async () => {

    const { call, workspace } = await setup();

    expect((await call('run_simulation', { seconds: 99 })).text).toStartWith('INVALID_JSON');

    await writeFile(join(workspace, 'assembly.json'), '{ not json');

    const broken = await call('check_design', {});

    expect(broken.isError).toBe(true);
    expect(broken.text).toContain('assembly.json');
}, 60000);

test('show_parts points the viewport at known parts only', async () => {

    const { call, events } = await setup();

    const viewport = () => events.filter((event) => event.type.startsWith('viewport.')).map((event) => event.type);

    expect((await call('show_parts', { partIds: ['ghost'] })).text).toContain('Unknown part IDs: ghost');
    expect(viewport()).toEqual([]);

    await call('show_parts', { partIds: ['wheel'] });

    expect(viewport()).toEqual(['viewport.highlight', 'viewport.focus']);
});

test('set_environment saves a built world that the next run_simulation uses', async () => {

    const { call, target } = await setup();

    // The wheel hangs from a fixed axle at the origin, so on an empty world nothing touches it.
    const before = JSON.parse((await call('run_simulation', { seconds: 0.5 })).text);

    expect(before.metrics.find((metric: { metric: string }) => metric.metric === 'contacts')?.value ?? 0).toBe(0);

    const result = await call('set_environment', { gravity: 'moon', features: [{ type: 'ground' }, { type: 'ramp', angleDeg: 20, x: 1 }] });

    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('Gravity moon');
    expect(result.text).toContain('4 fixed objects');

    const { environment } = await $$experiment.get(target);

    expect(environment.gravity).toEqual({ x: 0, y: -1.62, z: 0 });
    expect(environment.objects.map((object) => object.id)).toEqual(['ground-1', 'ramp-1', 'ramp-1-support', 'ramp-1-landing']);

    // The ground's top is y = 0, so it now cuts through the lower half of the 80 mm wheel.
    const after = JSON.parse((await call('run_simulation', { seconds: 0.5 })).text);

    expect(after.metrics.find((metric: { metric: string }) => metric.metric === 'contacts')?.value).toBeGreaterThan(0);
}, 60000);

test('set_environment rejects out-of-range specs and keeps the saved world', async () => {

    const { call, target } = await setup();

    const saved = (await $$experiment.get(target)).environment;

    for (const spec of [{ features: [{ type: 'ramp', angleDeg: 89 }] }, { gravity: 'jupiter' }, { features: Array.from({ length: 13 }, () => ({ type: 'ground' })) }]) {

        const result = await call('set_environment', spec);

        expect(result.isError).toBe(true);
        expect(result.text).toStartWith('INVALID_JSON');
    }

    expect((await call('set_environment', { features: [{ type: 'ramp', angleDeg: 89 }] })).text).toContain('features.0.angleDeg');
    expect((await $$experiment.get(target)).environment).toEqual(saved);
});

test('apply_edits adds a part to a linkage that is saved in shorthand', async () => {

    const { workspace, call } = await setup();

    const steel = { name: 'Steel', density: 7800, friction: 0.3 };

    await writeFile(
        join(workspace, 'design.ts'),
        "import { makeBox } from 'replicad';\nexport function design() {\n    const base = makeBox([0, 0, 0], [40, 20, 5]);\n    const arm = makeBox([0, 0, 6], [40, 8, 10]);\n    const foot = makeBox([0, 0, -6], [10, 10, -1]);\n    return { base, arm, foot };\n}\n",
    );
    await writeFile(
        join(workspace, 'assembly.json'),
        JSON.stringify({
            version: 1,
            name: 'Lever',
            links: [
                ['base', 'Base', 'fixed', steel],
                ['arm', 'Arm', 'dynamic', steel],
            ],
            hinges: [['pivot', 'base', 'arm', [4, 4, 5], 'z']],
        }),
    );

    const transform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const result = await call('apply_edits', { summary: 'Add a foot', parts: [{ id: 'foot', name: 'Foot', geometry: 'foot', motion: 'fixed', material: steel, transform }] });

    expect(result.text).not.toContain('unchanged');

    const saved = JSON.parse(await readFile(join(workspace, 'assembly.json'), 'utf8'));

    expect(saved.parts.map((part: { id: string }) => part.id)).toEqual(['base', 'arm', 'foot']);
    expect(saved.joints.map((joint: { id: string }) => joint.id)).toEqual(['pivot']);
    expect(saved.links).toBeUndefined();
}, 60000);
