import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { $$cad } from '@repo/cad';
import { $$metrics } from '@repo/evaluation';
import { $$world } from '@repo/physics';
import { NotImplementedError, type CompiledDesign, type Environment, type Joint, type MeshData, type Part, type Vector3 } from '@repo/types';

import { $$experiment, $$harness } from './index.ts';

const origin = { x: 0, y: 0, z: 0 };

const unrotated = { ...origin, w: 1 };

const at = (x: number, y: number, z = 0) => ({ position: { x, y, z }, rotation: unrotated });

/** Closed blocks in one mesh, each as its size and centre in metres. */
function blocks(...list: { size: [number, number, number]; centre?: Vector3 }[]): MeshData {

    const faces = [
        [0, 1, 3, 2],
        [4, 6, 7, 5],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 2, 6, 4],
        [1, 5, 7, 3],
    ];

    return {
        vertices: list.flatMap(({ size: [x, y, z], centre = origin }) =>
            [-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [-1, 1].map((c) => ({ x: centre.x + (a * x) / 2, y: centre.y + (b * y) / 2, z: centre.z + (c * z) / 2 })))),
        ),
        triangles: list.flatMap((_, index) =>
            faces.flatMap((face): [number, number, number][] => {

                const [a, b, c, d] = face.map((corner) => corner + index * 8);

                return [
                    [a, b, c],
                    [a, c, d],
                ];
            }),
        ),
    };
}

const part = (id: string, mesh: MeshData, position: Vector3 = origin, motion: Part['motion'] = 'dynamic'): Part => ({
    id,
    name: id,
    motion,
    mesh,
    transform: { position, rotation: unrotated },
    material: { name: 'Steel', density: 7850, friction: 0.5 },
    colliders: [{ type: 'mesh', mesh }],
});

const ground: Environment = {
    gravity: { x: 0, y: -9.81, z: 0 },
    objects: [{ id: 'ground', shape: { type: 'box', size: { x: 20, y: 0.2, z: 20 } }, transform: at(0, -0.1), friction: 0.7 }],
};

async function simulate({ parts, joints = [], environment = ground, seconds = 2 }: { parts: Part[]; joints?: Joint[]; environment?: Environment; seconds?: number }) {

    const design: CompiledDesign = { assembly: { name: 'Test', groups: [] }, parts, joints };

    const world = $$world.create({ runtime: await $$world.initialize(), design, environment, config: { timeStep: 1 / 120, steps: seconds * 120 } });

    try {

        const result = $$world.simulate(world);

        const first = result.frames[0].transforms;

        const last = result.frames.at(-1)!.transforms;

        const movedMm = (id: string) => ['x', 'y', 'z'].map((axis) => (last[id].position[axis as 'x'] - first[id].position[axis as 'x']) * 1000);

        return { ...result, last, movedMm };
    } finally {

        $$world.dispose(world);
    }
}

// Four walls and a floor: its convex hull is a solid block.
const tray = blocks(
    { size: [0.1, 0.004, 0.1], centre: { x: 0, y: 0.002, z: 0 } },
    { size: [0.004, 0.03, 0.1], centre: { x: 0.048, y: 0.015, z: 0 } },
    { size: [0.004, 0.03, 0.1], centre: { x: -0.048, y: 0.015, z: 0 } },
    { size: [0.1, 0.03, 0.004], centre: { x: 0, y: 0.015, z: 0.048 } },
    { size: [0.1, 0.03, 0.004], centre: { x: 0, y: 0.015, z: -0.048 } },
);

test('parts of a few millimetres rest where they are put', async () => {

    for (const mm of [2, 3, 5, 12, 200]) {

        const size = mm / 1000;

        const { movedMm } = await simulate({ parts: [part('cube', blocks({ size: [size, size, size] }), { x: 0, y: size / 2, z: 0 })] });

        assert.ok(
            movedMm('cube').every((moved) => Math.abs(moved) < 0.1),
            mm + ' mm: ' + movedMm('cube'),
        );
    }
});

test('a load stays in a hollow part instead of being thrown out of its hull', async () => {

    const load = blocks({ size: [0.03, 0.03, 0.03] });

    for (const motion of ['dynamic', 'fixed'] as const) {

        const { movedMm, contactPairs, passThrough } = await simulate({ parts: [part('tray', tray, origin, motion), part('load', load, { x: 0, y: 0.024, z: 0 })] });

        // It falls 5 mm to the floor of the tray.
        const [x, y, z] = movedMm('load');

        assert.ok(Math.abs(x) < 0.1 && Math.abs(z) < 0.1 && Math.abs(y + 5) < 0.2, motion + ': ' + [x, y, z]);
        assert.equal(contactPairs?.length, 1);
        assert.equal(passThrough, undefined);
    }
});

test('a hollow part weighs what its real shape weighs', async () => {

    // A motor of known torque spins a ring. Its hull, a solid disc, would turn much slower.
    const ring = blocks(
        { size: [0.1, 0.004, 0.01], centre: { x: 0, y: 0, z: 0.045 } },
        { size: [0.1, 0.004, 0.01], centre: { x: 0, y: 0, z: -0.045 } },
        { size: [0.01, 0.004, 0.08], centre: { x: 0.045, y: 0, z: 0 } },
        { size: [0.01, 0.004, 0.08], centre: { x: -0.045, y: 0, z: 0 } },
    );

    const bar = (x: number, z: number, away: number) => 7850 * x * 0.004 * z * ((x * x + z * z) / 12 + away * away);

    const inertia = 2 * bar(0.1, 0.01, 0.045) + 2 * bar(0.01, 0.08, 0.045);

    const torque = 0.0005;

    const { last } = await simulate({
        parts: [part('base', blocks({ size: [0.01, 0.01, 0.01] }), { x: 0, y: -0.02, z: 0 }, 'fixed'), part('ring', ring)],
        joints: [
            {
                id: 'spin',
                type: 'revolute',
                partA: 'base',
                partB: 'ring',
                frameA: at(0, 0.02),
                frameB: at(0, 0),
                axis: { x: 0, y: 1, z: 0 },
                motor: { targetVelocity: 100, maxTorque: torque },
            },
        ],
        environment: { ...ground, gravity: origin, objects: [] },
        seconds: 0.5,
    });

    const turned = 2 * Math.atan2(last.ring.rotation.y, last.ring.rotation.w);

    const expected = (torque / inertia) * 0.125;

    assert.ok(expected < Math.PI && Math.abs(turned - expected) < expected * 0.02, `turned ${turned}, expected ${expected}`);
});

/** A square ring standing in another one, like two links of a chain. */
const link = (x: number, upright: boolean) =>
    blocks(
        ...[-1, 1].flatMap((side) => [
            { size: [0.05, 0.005, 0.005] as [number, number, number], centre: { x, y: upright ? side * 0.0225 : 0, z: upright ? 0 : side * 0.0225 } },
            { size: (upright ? [0.005, 0.05, 0.005] : [0.005, 0.005, 0.05]) as [number, number, number], centre: { x: x + side * 0.0225, y: 0, z: 0 } },
        ]),
    );

test('two hollow parts around each other pass through and are named', async () => {

    const { passThrough, contactPairs, movedMm } = await simulate({
        parts: [part('first', link(0, true)), part('second', link(0.03, false))],
        environment: { ...ground, gravity: origin, objects: [] },
    });

    assert.deepEqual(passThrough, [['first', 'second']]);
    assert.deepEqual(contactPairs, []);
    assert.ok(movedMm('second').every((moved) => Math.abs(moved) < 0.01));
});

test('parts held by fixed joints turn as one body at the speed of the motor', async () => {

    const arm = blocks({ size: [0.16, 0.01, 0.01], centre: { x: 0.08, y: 0.1, z: 0 } });

    const mast = blocks({ size: [0.02, 0.1, 0.02], centre: { x: 0, y: 0.05, z: 0 } });

    const { frames, last } = await simulate({
        parts: [part('base', blocks({ size: [0.1, 0.01, 0.1], centre: { x: 0, y: -0.006, z: 0 } }), origin, 'fixed'), part('mast', mast), part('arm', arm)],
        joints: [
            { id: 'mount', type: 'fixed', partA: 'mast', partB: 'arm', frameA: at(0, 0.1), frameB: at(0, 0.1) },
            {
                id: 'slew',
                type: 'revolute',
                partA: 'base',
                partB: 'mast',
                frameA: at(0, 0),
                frameB: at(0, 0),
                axis: { x: 0, y: 1, z: 0 },
                motor: { targetVelocity: 0.6, maxTorque: 0.5 },
            },
        ],
        environment: { ...ground, objects: [] },
    });

    const turn = 2 * Math.atan2(last.mast.rotation.y, last.mast.rotation.w);

    assert.ok(Math.abs(turn - 1.2) < 0.02, 'turned ' + turn);

    for (const { transforms } of frames) assert.deepEqual(transforms.arm.rotation, transforms.mast.rotation);
});

test('a moving joint between rigidly held parts is an error the agent can act on', async () => {

    const block = blocks({ size: [0.02, 0.02, 0.02] });

    const frames = { frameA: at(0, 0), frameB: at(0, 0) };

    await assert.rejects(
        simulate({
            parts: [part('a', block), part('b', block)],
            joints: [
                { id: 'glue', type: 'fixed', partA: 'a', partB: 'b', ...frames },
                { id: 'hinge', type: 'revolute', partA: 'a', partB: 'b', axis: { x: 0, y: 0, z: 1 }, ...frames },
            ],
        }),
        /hinge cannot move/,
    );
});

test('a wheel that spins on the spot does not travel, wherever its origin is', async () => {

    const hinge = (x: number): Joint => ({
        id: 'axle',
        type: 'revolute',
        partA: 'stand',
        partB: 'wheel',
        frameA: at(x, 0.3),
        frameB: at(x, 0.3),
        axis: { x: 0, y: 0, z: 1 },
        motor: { targetVelocity: 6, maxTorque: 5 },
    });

    for (const x of [0, 0.3]) {

        const centre = { x, y: 0.3, z: 0 };

        // Drawn in place: both parts keep their origin at the world's origin.
        const parts = [
            part('stand', blocks({ size: [0.02, 0.02, 0.02], centre: { ...centre, z: 0.1 } }), origin, 'fixed'),
            part('wheel', blocks({ size: [0.1, 0.1, 0.02], centre })),
        ];

        const joints = [hinge(x)];

        const result = await simulate({ parts, joints, seconds: 3 });

        const design: CompiledDesign = { assembly: { name: 'Test', groups: [] }, parts, joints };

        const measured = $$metrics.measure(design, result, {
            seconds: 3,
            part: 'wheel',
            axis: 'x',
            driver: null,
            checks: [{ metric: 'travel', operator: 'atMost', target: 10 }],
            unsupported: [],
        });

        assert.ok(measured[0].value < 0.001, 'at ' + x + ' m it travelled ' + measured[0].value);
    }
});

test('a part that starts inside the ground is named', async () => {

    const cube = blocks({ size: [0.04, 0.04, 0.04] });

    const { buried } = await simulate({ parts: [part('sunk', cube, { x: 0, y: -0.01, z: 0 }), part('resting', cube, { x: 1, y: 0.02, z: 0 })], seconds: 0.1 });

    assert.deepEqual(buried, ['sunk']);
});

test('a moving joint with a rotated frame is reported before the simulation refuses it', () => {

    const block = blocks({ size: [0.02, 0.02, 0.02] });

    const rotated = { position: origin, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } };

    const joints: Joint[] = [{ id: 'slide', type: 'prismatic', partA: 'a', partB: 'b', axis: { x: 1, y: 0, z: 0 }, frameA: rotated, frameB: at(0, 0) }];

    const { warnings } = $$cad.inspectDesign({ assembly: { name: 'Test', groups: [] }, parts: [part('a', block), part('b', block)], joints });

    assert.match(warnings.join(' '), /slide.*unrotated frames/);
});

test('a simulation in a process of its own gives the same numbers as one in this process', async (t) => {

    const root = await mkdtemp(join(tmpdir(), 'process-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const cube = blocks({ size: [0.04, 0.04, 0.04] });

    const hinge = { type: 'revolute', partA: 'stand', axis: { x: 0, y: 0, z: 1 }, frameB: at(0, 0) } as const;

    // Everything a result can hold: contacts, hollow parts, a part in the ground, motors and rigid groups.
    const parts = [
        part('tray', tray),
        part('load', blocks({ size: [0.03, 0.03, 0.03] }), { x: 0.003, y: 0.024, z: 0 }),
        part('first', link(0, true), { x: 1, y: 0.2, z: 0 }),
        part('second', link(0.03, false), { x: 1, y: 0.2, z: 0 }),
        part('sunk', cube, { x: 2, y: -0.01, z: 0 }),
        part('stand', cube, { x: 3, y: 0.3, z: 0.1 }, 'fixed'),
        part('crank', cube, { x: 3, y: 0.3, z: 0 }),
        part('tip', cube, { x: 3.1, y: 0.3, z: 0 }),
    ];

    const joints: Joint[] = [
        { ...hinge, id: 'drive', partB: 'crank', frameA: at(0, 0, -0.1), motor: { targetVelocity: 7, maxTorque: 2 } },
        { id: 'glue', type: 'fixed', partA: 'crank', partB: 'tip', frameA: at(0.1, 0), frameB: at(0, 0) },
    ];

    const design: CompiledDesign = { assembly: { name: 'Test', groups: [] }, parts, joints };

    const config = { timeStep: 1 / 120, steps: 180, trackPartId: 'load' };

    const target = { root, experimentId: 'one', runtime: null };

    await $$experiment.create(target, { task: { requirements: 'Move', simulation: config }, environment: ground, objectives: [] });

    const { simulation } = await $$harness.probe(target, design);

    const world = $$world.create({ runtime: await $$world.initialize(), design, environment: ground, config });

    t.after(() => $$world.dispose(world));

    const expected = $$world.simulate(world);

    assert.deepEqual(simulation, expected);
    assert.deepEqual([expected.passThrough, expected.buried, expected.frames.length], [[['first', 'second']], ['sunk'], 181]);
    assert.ok(expected.contactPairs?.length && expected.trackedMiddle && expected.frames.at(-1)?.environmentContacts?.length);

    // What the engine cannot do and what is wrong with the design stay two different errors.
    const turned = { position: origin, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } };

    await assert.rejects($$harness.probe(target, { ...design, joints: [{ ...joints[0], frameB: turned }] }), NotImplementedError);
    await assert.rejects($$harness.probe(target, { ...design, joints: [...joints, { ...hinge, id: 'slip', partA: 'crank', partB: 'tip', frameA: at(0, 0) }] }), /slip cannot move/);
});
