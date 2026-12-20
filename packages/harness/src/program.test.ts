import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ExperimentProgramZod, type CompiledDesign } from '@repo/types';
import { $$world } from '@repo/physics';

import { $$program } from './program.ts';

const origin = { x: 0, y: 0, z: 0 };

const identity = { ...origin, w: 1 };

function part(id: string, motion: 'fixed' | 'dynamic', position = origin) {

    return {
        id,
        name: id,
        material: { name: 'Steel', density: 2700, friction: 0.3 },
        motion,
        transform: { position, rotation: identity },
        colliders: [{ type: 'box' as const, size: { x: 0.1, y: 0.1, z: 0.1 } }],
        mesh: {
            vertices: [
                { x: -0.05, y: -0.05, z: -0.05 },
                { x: 0.05, y: -0.05, z: -0.05 },
                { x: 0.05, y: 0.05, z: -0.05 },
            ],
            triangles: [[0, 1, 2]] as [number, number, number][],
        },
    };
}

const design: CompiledDesign = {
    assembly: {
        name: 'Hinge',
        groups: [
            {
                name: 'Linkage',
                components: [
                    { id: 'base', name: 'base', material: 'Steel' },
                    { id: 'arm', name: 'arm', material: 'Steel' },
                ],
            },
        ],
    },
    parts: [part('base', 'fixed'), part('arm', 'dynamic', { x: 0.2, y: 0, z: 0 })],
    joints: [
        {
            id: 'hinge',
            type: 'revolute',
            partA: 'base',
            partB: 'arm',
            axis: { x: 0, y: 0, z: 1 },
            frameA: { position: origin, rotation: identity },
            frameB: { position: { x: -0.2, y: 0, z: 0 }, rotation: identity },
        },
    ],
};

const environment = { gravity: { x: 0, y: 0, z: 0 }, objects: [] };

test('a driven hinge keeps its pose when the motor is released', async () => {

    const driven = await $$program.run({
        design,
        environment,
        program: {
            timeStep: 1 / 60,
            trackPartId: 'arm',
            operations: [
                { type: 'drive', jointId: 'hinge', motor: { targetVelocity: 4, maxTorque: 0.4 } },
                { type: 'wait', seconds: 0.5 },
            ],
        },
    });

    const released = await $$program.run({
        design,
        environment,
        program: {
            timeStep: 1 / 60,
            trackPartId: 'arm',
            operations: [
                { type: 'drive', jointId: 'hinge', motor: { targetVelocity: 4, maxTorque: 0.4 } },
                { type: 'wait', seconds: 0.5 },
                { type: 'release', jointId: 'hinge' },
                { type: 'wait', seconds: 0.25 },
            ],
        },
    });

    const driveEnd = driven.frames.at(-1)!.transforms.arm.rotation;

    const coastStart = released.frames[driven.frames.length - 1].transforms.arm.rotation;

    assert.ok(Math.hypot(driveEnd.x - coastStart.x, driveEnd.y - coastStart.y, driveEnd.z - coastStart.z, driveEnd.w - coastStart.w) < 1e-6);
    assert.ok(released.frames.length > driven.frames.length);
    assert.equal(released.phases?.length, 4);
    assert.notDeepEqual(released.frames[0].transforms.arm, released.frames.at(-1)?.transforms.arm);
});

test('repeating a sequence continues from the previous pose', async () => {

    const once = await $$program.run({
        design,
        environment,
        program: {
            timeStep: 1 / 60,
            operations: [
                { type: 'drive', jointId: 'hinge', motor: { targetVelocity: 3, maxTorque: 0.4 } },
                { type: 'wait', seconds: 0.4 },
            ],
        },
    });

    const twice = await $$program.run({
        design,
        environment,
        program: {
            timeStep: 1 / 60,
            operations: [
                {
                    type: 'repeat',
                    count: 2,
                    operations: [
                        { type: 'drive', jointId: 'hinge', motor: { targetVelocity: 3, maxTorque: 0.4 } },
                        { type: 'wait', seconds: 0.4 },
                    ],
                },
            ],
        },
    });

    assert.deepEqual(twice.frames[once.frames.length - 1].transforms.arm, once.frames.at(-1)?.transforms.arm);
    assert.notDeepEqual(twice.frames.at(-1)?.transforms.arm, once.frames.at(-1)?.transforms.arm);
});

test('force and spawn act in the same world without resetting', async () => {

    const result = await $$program.run({
        design,
        environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
        program: {
            timeStep: 1 / 60,
            operations: [
                { type: 'spawn', partId: 'workpiece', size: { x: 0.05, y: 0.05, z: 0.05 }, position: { x: 0, y: 0.4, z: 0 }, density: 500, friction: 0.4 },
                { type: 'wait', seconds: 0.1 },
                { type: 'force', partId: 'workpiece', force: { x: 2, y: 0, z: 0 }, seconds: 0.2 },
            ],
        },
    });

    const spawned = result.frames[1].transforms.workpiece;

    const end = result.frames.at(-1)!.transforms.workpiece;

    assert.ok(spawned);
    assert.ok(end.position.y < spawned.position.y);
    assert.ok(end.position.x > spawned.position.x);

    const mass = 500 * 0.05 ** 3;

    assert.ok(Math.abs(end.position.x - spawned.position.x - 0.5 * (2 / mass) * 0.2 ** 2) < 0.02);
});

test('phased simulation schema rejects incomplete recordings', async () => {

    const { SimulationResultZod } = await import('@repo/types');

    assert.equal(
        SimulationResultZod.safeParse({
            config: { timeStep: 0.01, steps: 10 },
            frames: [],
            phases: [{ id: 'phase-0', startStep: 4, endStep: 1 }],
        }).success,
        false,
    );
});

test('nested repeats and oversized schedules are rejected before expansion', () => {

    const wait = { type: 'wait' as const, seconds: 0.1 };

    let nested: { type: 'repeat'; count: number; operations: unknown[] } | typeof wait = wait;

    for (let i = 0; i < 4; i++) nested = { type: 'repeat', count: 8, operations: [nested] };

    assert.equal(ExperimentProgramZod.safeParse({ timeStep: 1 / 60, operations: [nested] }).success, false);
    assert.equal(
        ExperimentProgramZod.safeParse({
            timeStep: 1 / 60,
            operations: [{ type: 'repeat', count: 8, operations: Array.from({ length: 12 }, () => wait) }],
        }).success,
        false,
    );
});

test('invalid programs and unknown joints fail before a reused world', async () => {

    assert.equal(
        ExperimentProgramZod.safeParse({ timeStep: 1 / 60, operations: [{ type: 'drive', jointId: 'hinge', motor: { targetVelocity: 1, maxTorque: 1 } }] }).success,
        false,
    );

    await assert.rejects(
        $$program.run({
            design,
            environment,
            program: {
                timeStep: 1 / 60,
                operations: [
                    { type: 'release', jointId: 'missing' },
                    { type: 'wait', seconds: 0.1 },
                ],
            },
        }),
        /Unknown rigid body|No motor|revolute/,
    );

    const runtime = await $$world.initialize();

    const world = $$world.create({ runtime, design, environment, config: { timeStep: 1 / 60, steps: 2 } });

    $$world.dispose(world);
    assert.throws(() => $$world.step(world), /disposed/);
});
