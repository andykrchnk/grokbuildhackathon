import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$experiment, $$harness } from '@repo/harness';
import { changeMaterial, MaterialChangeZod, materialPresets, MaterialZod, presetMaterial } from '@repo/types';

// Uses the real CAD runner to build the reference wheel's preview.
process.env.CAD_RUNTIME ??= 'process';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const root = await mkdtemp(join(tmpdir(), 'materials-'));

afterAll(() => rm(root, { recursive: true, force: true }));

test('a preset material reaches the working source and the preview without a rebuild', async () => {

    const experimentId = crypto.randomUUID();

    const target = { root, experimentId };

    await $$experiment.create(target, { task: { requirements: 'Spin a wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const workspace = join(root, experimentId, 'workspace');

    await mkdir(workspace, { recursive: true });

    for (const name of ['design.ts', 'assembly.json']) await writeFile(join(workspace, name), await readFile(new URL(name, reference), 'utf8'));

    const compiled = await $$harness.createSandbox().compile(await $$experiment.readWorkspace(workspace));

    await writeFile(join(root, experimentId, 'preview.json'), JSON.stringify({ ...compiled, revision: crypto.randomUUID() }));

    const before = await $$experiment.preview(target);

    const after = await $$experiment.setMaterial(target, 'wheel', { material: 'rubber' });

    expect(after?.parts.find((part) => part.id === 'wheel')?.material).toEqual(presetMaterial('rubber'));
    expect(after?.revision).not.toBe(before.revision);
    expect(JSON.parse(await readFile(join(workspace, 'assembly.json'), 'utf8')).parts.find((part: { id: string }) => part.id === 'wheel').material.name).toBe('Rubber');
    expect((await $$experiment.preview(target)).parts.find((part) => part.id === 'wheel')?.material.restitution).toBe(0.8);
    await expect($$experiment.setMaterial(target, 'missing', { material: 'steel' })).rejects.toThrow('Unknown part');

    // A finish and a color reach the same two files, keep the physics and survive another build.
    const painted = { ...presetMaterial('rubber'), finish: 'painted', color: '#c8442e' };

    await $$experiment.setMaterial(target, 'wheel', { finish: 'painted', color: '#c8442e' });

    const wheel = ({ parts }: { parts: { id: string; material: unknown }[] }) => parts.find((part) => part.id === 'wheel')?.material;

    expect(wheel(JSON.parse(await readFile(join(workspace, 'assembly.json'), 'utf8')))).toEqual(painted);
    expect(wheel(await $$experiment.preview(target))).toEqual(painted);
    expect(wheel(await $$harness.createSandbox().compile(await $$experiment.readWorkspace(workspace)))).toEqual(painted);

    // Null goes back to the material's own look.
    await $$experiment.setMaterial(target, 'wheel', { finish: null, color: null });
    expect(wheel(await $$experiment.preview(target))).toEqual(presetMaterial('rubber'));
}, 60000);

test('changes made at the same moment are all kept, and only a look keeps the stored run', async () => {

    const target = { root, experimentId: crypto.randomUUID() };

    await $$experiment.create(target, { task: { requirements: 'Spin a wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const directory = join(root, target.experimentId);

    await mkdir(join(directory, 'workspace'), { recursive: true });

    for (const name of ['design.ts', 'assembly.json']) await writeFile(join(directory, 'workspace', name), await readFile(new URL(name, reference), 'utf8'));

    const compiled = await $$harness.createSandbox().compile(await $$experiment.readWorkspace(join(directory, 'workspace')));

    await writeFile(join(directory, 'preview.json'), JSON.stringify({ ...compiled, revision: crypto.randomUUID(), iterationId: 'run-1' }));

    await Promise.all([
        $$experiment.setMaterial(target, 'wheel', { color: '#112233' }),
        $$experiment.setMaterial(target, 'axle', { color: '#445566' }),
        $$experiment.setMaterial(target, 'wheel', { finish: 'painted' }),
    ]);

    const painted = await $$experiment.preview(target);

    expect(painted.parts.map(({ id, material }) => [id, material.color, material.finish])).toEqual([
        ['axle', '#445566', undefined],
        ['wheel', '#112233', 'painted'],
    ]);
    expect(painted.iterationId).toBe('run-1');

    await $$experiment.setMaterial(target, 'wheel', { material: 'rubber' });
    expect((await $$experiment.preview(target)).iterationId).toBeUndefined();
}, 60000);

test('every preset is a valid material', () => {

    for (const preset of materialPresets) expect(presetMaterial(preset.id).density).toBeGreaterThan(0);
});

test('a new preset starts with its own look and a new look keeps the physics', () => {

    const custom = { name: 'Aluminium 6061', density: 2700, friction: 0.3 };

    expect(changeMaterial(custom, { finish: 'anodized', color: '#2f5fb8' })).toEqual({ ...custom, finish: 'anodized', color: '#2f5fb8' });
    expect(changeMaterial({ ...custom, finish: 'anodized', color: '#2f5fb8' }, { color: null })).toEqual({ ...custom, finish: 'anodized' });
    expect(changeMaterial({ ...custom, finish: 'anodized', color: '#2f5fb8' }, { material: 'steel' })).toEqual(presetMaterial('steel'));
    expect(changeMaterial(custom, { material: 'steel', finish: 'polished' })).toEqual({ ...presetMaterial('steel'), finish: 'polished' });
    expect(changeMaterial(custom, {})).toEqual(custom);
});

test('an unknown finish or a malformed color is refused, and designs without a finish stay valid', () => {

    expect(MaterialZod.safeParse({ name: 'Steel', density: 7850, friction: 0.6 }).success).toBe(true);
    expect(MaterialZod.safeParse({ name: 'Steel', density: 7850, friction: 0.6, finish: 'shiny' }).success).toBe(false);
    expect(MaterialChangeZod.safeParse({ finish: 'shiny' }).success).toBe(false);
    expect(MaterialChangeZod.safeParse({ color: 'red' }).success).toBe(false);
    expect(MaterialChangeZod.safeParse({ color: null, finish: null }).success).toBe(true);
});
