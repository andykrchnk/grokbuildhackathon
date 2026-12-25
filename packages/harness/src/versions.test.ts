import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $$cad } from '@repo/cad';
import { ExperimentInputZod, type DesignSource } from '@repo/types';

import { $$experiment, $$harness, BusyError } from './index.ts';

const input = ExperimentInputZod.parse({
    task: { requirements: 'A wheel on an axle' },
    environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
    objectives: [],
});

const example = new URL('../../../examples/wheel/', import.meta.url);

const design = await readFile(new URL('design.ts', example), 'utf8');

const json = await readFile(new URL('assembly.json', example), 'utf8');

/** Compiles every part to a box whose width tells the builds apart. */
function compile(source: DesignSource) {

    const width = 40 + source.design.length - design.length;

    const box = { vertices: [0, 0, 0, width, 0, 0, 0, 12, 0, 0, 0, 12], triangles: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };

    return $$cad.compileDesign({ run: async (_text, keys) => keys.map(() => box) }, source);
}

async function project(t: TestContext) {

    const root = await mkdtemp(join(tmpdir(), 'versions-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'wheel' };

    await $$experiment.create(target, input);

    /** One run of the agent that leaves the design with this comment at its end. */
    function build(comment: string) {

        return $$experiment.edit(
            target,
            async (dir) => {

                await writeFile(join(dir, 'design.ts'), design + comment);
                await writeFile(join(dir, 'assembly.json'), json);
            },
            new AbortController().signal,
            compile,
        );
    }

    return { target, build };
}

test('every design a run without checks leaves stays in the history and opens as it was', async (t) => {

    const { target, build } = await project(t);

    assert.deepEqual(await $$experiment.getVersions(target), []);
    await build('');

    const first = await $$experiment.preview(target);

    await build('\n// second');

    const second = await $$experiment.preview(target);

    const versions = await $$experiment.getVersions(target);

    assert.deepEqual(
        versions.map((version) => version.id),
        [first.revision, second.revision],
    );
    assert.ok(versions.every((version) => !Number.isNaN(Date.parse(version.createdAt))));
    assert.deepEqual(await $$experiment.preview(target, first.revision), first);
    assert.equal((await $$experiment.readSource(target, first.revision)).design, design);
    assert.equal((await $$experiment.readSource(target)).design, design + '\n// second');
    assert.deepEqual(await $$experiment.getIterations(target), [], 'an untested design is not a measured iteration');
    await assert.rejects($$experiment.preview(target, crypto.randomUUID()), { code: 'ENOENT' });
});

test('an earlier version can be simulated and exported', async (t) => {

    const { target, build } = await project(t);

    await build('');

    const { revision = '' } = await $$experiment.preview(target);

    await build('\n// second');

    const context = { ...target, runtime: null };

    const result = await $$harness.simulate(context, { timeStep: 1 / 120, steps: 12 }, { revision });

    assert.ok(result.frames.length > 1);
    await assert.rejects($$harness.simulate(context, { timeStep: 1 / 120, steps: 12 }, { revision: crypto.randomUUID() }), /Reload/);

    const old = await $$harness.exportDesign({ ...context, iterationId: revision }, 'stl');

    assert.notDeepEqual(old.bytes, (await $$harness.exportDesign(context, 'stl')).bytes);
});

test('a design from before the history, or one with a new color, is kept when a run replaces it', async (t) => {

    const { target, build } = await project(t);

    await build('');
    await rm(join(target.root, 'wheel/versions'), { recursive: true });
    await $$experiment.setMaterial(target, 'wheel', { color: '#ff0000' });

    const painted = await $$experiment.preview(target);

    await build('\n// second');

    const versions = await $$experiment.getVersions(target);

    assert.equal(versions.length, 2);
    assert.equal(versions[0].id, painted.revision);
});

test('a draft with fewer parts than the saved design leaves it as it is, but stays in the history', async (t) => {

    const { target, build } = await project(t);

    await build('');

    const saved = await $$experiment.preview(target);

    const assembly = JSON.parse(json);

    const smaller = {
        design: design.replace('return { axle, wheel }', 'return { wheel }'),
        assembly: { ...assembly, parts: assembly.parts.filter((part: { id: string }) => part.id === 'wheel'), joints: [] },
    };

    await $$experiment.saveDraft(target, smaller, await compile(smaller));
    assert.deepEqual(await $$experiment.recoverDrafts({ root: target.root }), ['wheel']);
    assert.deepEqual(await $$experiment.preview(target), saved);

    const versions = await $$experiment.getVersions(target);

    assert.equal(versions.length, 2);
    assert.equal(versions[0].id, saved.revision);

    const { id } = versions[1];

    const kept = await $$experiment.preview(target, id);

    assert.equal(kept.revision, id);
    assert.deepEqual(
        kept.parts.map((part) => part.id),
        ['wheel'],
    );
    assert.equal((await $$experiment.readSource(target, id)).design, smaller.design);
    assert.deepEqual(await $$experiment.recoverDrafts({ root: target.root }), []);
});

test('the history keeps a bounded number of versions and drops the oldest', async (t) => {

    const { target, build } = await project(t);

    for (let index = 1; index <= 32; index++) await build('\n//' + 'x'.repeat(index));

    const versions = await $$experiment.getVersions(target);

    assert.equal(versions.length, 30);
    assert.equal((await $$experiment.readSource(target, versions[0].id)).design, design + '\n//xxx');
    assert.equal(versions.at(-1)?.id, (await $$experiment.preview(target)).revision);
    assert.ok((await readdir(join(target.root, 'wheel/versions'))).every((name) => /^\d{13}-[0-9a-f-]{36}\.json\.gz$/.test(name)));
});

test('a simulation nobody waits for any more ends and makes room for the next one', { timeout: 60_000 }, async (t) => {

    const { target, build } = await project(t);

    await build('');

    const { revision } = await $$experiment.preview(target);

    assert.ok(revision);

    const context = { ...target, runtime: null };

    const run = (steps: number, signal?: AbortSignal) => $$harness.simulate(context, { timeStep: 1 / 120, steps }, { revision }, signal);

    // More of them than can go on at once, so that some are still waiting.
    const controller = new AbortController();

    const stopped = Array.from({ length: 5 }, () => run(7200, controller.signal));

    setTimeout(() => controller.abort(), 50);

    for (const result of await Promise.allSettled(stopped)) assert.equal(result.status, 'rejected');

    assert.equal((await run(120)).frames.length, 121);
});

test('a full queue of simulations still has places for the team', async (t) => {

    const { target, build } = await project(t);

    await build('');

    const { revision } = await $$experiment.preview(target);

    assert.ok(revision);

    const controller = new AbortController();

    const context = { ...target, runtime: null };

    // Two work at most and forty wait, so this is more than the others may have.
    const others = Array.from({ length: 43 }, () => $$harness.simulate(context, { timeStep: 1 / 120, steps: 2400 }, { revision }, controller.signal));

    await assert.rejects(Promise.race(others), BusyError);

    const { frames } = await $$harness.simulate({ ...context, isTeam: true }, { timeStep: 1 / 120, steps: 12 }, { revision });

    assert.equal(frames.length, 13);
    controller.abort(new Error('enough'));
    await Promise.allSettled(others);
});
