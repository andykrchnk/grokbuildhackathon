import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EnvironmentSpecZod, EnvironmentZod, type EnvironmentObject, type EnvironmentSpecInput } from '@repo/types';

import { $$environment } from './environment.ts';
import { $$experiment } from './experiment.ts';
import { $$harness } from './harness.ts';

const course: EnvironmentSpecInput = {
    gravity: 'moon',
    groundFriction: 0.8,
    features: [
        { type: 'ground' },
        { type: 'ramp', angleDeg: 20, length: 2, x: 1 },
        { type: 'stairs', steps: 3, x: 5, landing: 0 },
        { type: 'bumps', count: 6, jitter: 0.5, seed: 7, x: 8, friction: 1.1 },
        { type: 'wall', x: 12, headingDeg: 90 },
        { type: 'obstacle', shape: 'sphere', radius: 0.2, x: 3, z: 1, color: '#aa5500' },
    ],
};

const find = (objects: EnvironmentObject[], id: string) => {

    const object = objects.find((item) => item.id === id);

    assert.ok(object, 'missing ' + id);

    return object;
};

test('the same spec always builds the same environment with readable IDs', () => {

    const first = $$environment.build(course);

    assert.deepEqual($$environment.build(structuredClone(course)), first);
    assert.equal(JSON.stringify($$environment.build(course)), JSON.stringify(first));
    assert.deepEqual(
        first.objects.map((object) => object.id),
        [
            'ground-1',
            'ramp-1',
            'ramp-1-support',
            'ramp-1-landing',
            'stairs-1-step-1',
            'stairs-1-step-2',
            'stairs-1-step-3',
            ...Array.from({ length: 6 }, (_, index) => `bumps-1-${index + 1}`),
            'wall-1',
            'obstacle-1',
        ],
    );
    assert.doesNotThrow(() => EnvironmentZod.parse(first));
    assert.deepEqual(first.gravity, { x: 0, y: -1.62, z: 0 });

    // Jitter comes from the seed: another seed moves the bumps, the same seed never does.
    const reseeded = $$environment.build({ ...course, features: [{ type: 'bumps', count: 6, jitter: 0.5, seed: 8, x: 8 }] });

    const bumps = (environment: typeof first) => environment.objects.filter((object) => object.id.startsWith('bumps-')).map((object) => object.transform.position.x);

    assert.notDeepEqual(bumps(reseeded), bumps(first));
});

test('surfaces rest on the ground and carry friction and colour', () => {

    const { objects } = $$environment.build(course);

    const ground = find(objects, 'ground-1');

    assert.equal(ground.shape.type === 'box' && ground.transform.position.y + ground.shape.size.y / 2, 0);
    assert.equal(ground.friction, 0.8);

    const top = find(objects, 'stairs-1-step-3');

    assert.ok(top.shape.type === 'box');
    assert.equal(top.transform.position.y - top.shape.size.y / 2, 0);
    assert.equal(top.shape.size.y, 0.45);

    const bump = find(objects, 'bumps-1-1');

    assert.ok(bump.shape.type === 'convexHull');
    assert.equal(Math.min(...bump.shape.points.map((point) => point.y)), 0);
    assert.equal(bump.friction, 1.1);

    const sphere = find(objects, 'obstacle-1');

    assert.deepEqual(sphere.shape, { type: 'sphere', radius: 0.2 });
    assert.equal(sphere.transform.position.y, 0.2);
    assert.equal(sphere.color, '#aa5500');
});

/** Rotates v by the unit quaternion q. */
function rotate(q: { x: number; y: number; z: number; w: number }, v: [number, number, number]) {

    const [x, y, z] = v;

    const ix = q.w * x + q.y * z - q.z * y,
        iy = q.w * y + q.z * x - q.x * z,
        iz = q.w * z + q.x * y - q.y * x,
        iw = -q.x * x - q.y * y - q.z * z;

    return [ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y, iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z, iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x];
}

const close = (actual: number[], expected: number[], tolerance = 1e-5) =>
    assert.ok(
        actual.every((value, i) => Math.abs(value - expected[i]) < tolerance),
        `${actual} ≉ ${expected}`,
    );

test('a ramp climbs at its angle and turns with its heading', () => {

    const { objects } = $$environment.build({ features: [{ type: 'ramp', angleDeg: 30, length: 2, width: 1, headingDeg: 90, landing: 0.5, x: 1, z: 2 }] });

    assert.deepEqual(
        objects.map((object) => object.id),
        ['ramp-1', 'ramp-1-support', 'ramp-1-landing'],
    );

    const plank = find(objects, 'ramp-1');

    assert.ok(plank.shape.type === 'box');

    const { rotation, position } = plank.transform;

    // Heading 90° then a 30° tilt: the plank's long axis climbs at 30° towards -Z, its top faces up the slope's normal.
    close(rotate(rotation, [1, 0, 0]), [0, 0.5, -Math.sqrt(3) / 2]);
    close(rotate(rotation, [0, 1, 0]), [0, Math.sqrt(3) / 2, 0.5]);
    close(
        [rotation.x, rotation.y, rotation.z, rotation.w],
        [Math.SQRT1_2 * Math.sin(Math.PI / 12), Math.SQRT1_2 * Math.cos(Math.PI / 12), Math.SQRT1_2 * Math.sin(Math.PI / 12), Math.SQRT1_2 * Math.cos(Math.PI / 12)],
    );
    assert.equal(plank.shape.size.x, 2);

    // The top face starts on the ground at (x, z) and ends 1 m up after a 1.732 m run.
    const { x: length, y: thickness } = plank.shape.size;

    const corner = (sign: number) => rotate(rotation, [(sign * length) / 2, thickness / 2, 0]).map((value, i) => value + [position.x, position.y, position.z][i]);

    close(corner(-1), [1, 0, 2]);
    close(corner(1), [1, 1, 2 - Math.sqrt(3)]);

    // The support stays below the plank's top face and the landing continues at its height.
    const support = find(objects, 'ramp-1-support');

    assert.ok(support.shape.type === 'convexHull');
    assert.ok(Math.max(...support.shape.points.map((point) => point.y)) < 1 - thickness / 4);

    const landing = find(objects, 'ramp-1-landing');

    assert.ok(landing.shape.type === 'box');
    close([landing.transform.position.x, landing.transform.position.z], [1, 2 - (Math.sqrt(3) + 0.25)]);
    assert.equal(landing.transform.position.y - landing.shape.size.y / 2, 0);
    close([landing.shape.size.y], [1]);
});

test('out-of-range specs are rejected before any geometry is built', () => {

    const invalid: unknown[] = [
        { features: [{ type: 'ramp', angleDeg: 80 }] },
        { features: [{ type: 'stairs', steps: 31 }] },
        { features: [{ type: 'bumps', count: 41 }] },
        { features: [{ type: 'obstacle', shape: 'box', size: { x: 50, y: 1, z: 1 } }] },
        { features: [{ type: 'wall', x: 500 }] },
        { features: [{ type: 'volcano' }] },
        { features: Array.from({ length: 13 }, () => ({ type: 'ground' })) },
        { features: Array.from({ length: 5 }, () => ({ type: 'bumps', count: 40 })) },
        { gravity: 'jupiter' },
        { gravity: { x: 0, y: -100, z: 0 } },
        { groundFriction: -1 },
        { features: [{ type: 'ground', depth: 3 }] },
    ];

    for (const spec of invalid) {

        assert.equal(EnvironmentSpecZod.safeParse(spec).success, false, JSON.stringify(spec));
        assert.throws(() => $$environment.build(spec as EnvironmentSpecInput));
    }

    // An empty spec is a flat Earth ground.
    const plain = $$environment.build({});

    assert.deepEqual(
        plain.objects.map((object) => object.id),
        ['ground-1'],
    );
    assert.equal(plain.gravity.y, -9.81);
});

test('setEnvironment replaces the read-only environment file atomically', async () => {

    const root = await mkdtemp(join(tmpdir(), 'environment-'));

    try {

        const workspace = { root, experimentId: 'course' };

        await $$experiment.create(workspace, { task: { requirements: 'Climb a ramp' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

        const built = $$environment.build(course);

        assert.deepEqual(await $$experiment.setEnvironment(workspace, built), built);
        assert.deepEqual((await $$experiment.get(workspace)).environment, built);
        assert.deepEqual(JSON.parse(await readFile(join(root, 'course', 'environment.json'), 'utf8')), built);
        assert.equal((await stat(join(root, 'course', 'environment.json'))).mode & 0o777, 0o444);

        // Invalid input never touches the saved file.
        await assert.rejects(() => $$experiment.setEnvironment(workspace, { gravity: { x: 0, y: 0, z: 0 }, objects: [built.objects[0], built.objects[0]] }));
        assert.deepEqual((await $$experiment.get(workspace)).environment, built);

        // A second replace works over the read-only file.
        const plain = $$environment.build({ gravity: 'mars' });

        await $$experiment.setEnvironment(workspace, plain);
        assert.deepEqual((await $$experiment.get(workspace)).environment, plain);

        await assert.rejects(() => $$experiment.setEnvironment({ root, experimentId: 'missing' }, plain), { code: 'ENOENT' });
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});

test('designs of many parts play the full time with fewer frames', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'many-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'many', runtime: null };

    await $$experiment.create(target, { task: { requirements: 'Drop blocks' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const vertices = [0, 0.01].flatMap((x) => [0, 0.01].flatMap((y) => [0, 0.01].map((z) => ({ x, y, z }))));

    const triangles = [
        [0, 1, 2],
        [1, 3, 2],
        [4, 6, 5],
        [5, 6, 7],
    ];

    const parts = Array.from({ length: 60 }, (_, i) => ({
        id: 'block-' + i,
        name: 'Block',
        motion: 'dynamic',
        material: { name: 'Steel', density: 7850, friction: 0.5 },
        transform: { position: { x: i, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        mesh: { vertices, triangles },
    }));

    const revision = crypto.randomUUID();

    await writeFile(join(root, 'many', 'preview.json'), JSON.stringify({ assembly: { name: 'Blocks', groups: [] }, parts, joints: [], revision }));

    const { config, frames } = await $$harness.simulate(target, { timeStep: 1 / 120, steps: 1200 }, { revision });

    assert.equal(config.steps * config.timeStep, 10);
    assert.equal(frames.length, 601);
    await assert.rejects($$harness.simulate(target, { timeStep: 100, steps: 10 }, { revision }), /too large/);
});
