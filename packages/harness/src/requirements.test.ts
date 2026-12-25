import assert from 'node:assert/strict';
import test from 'node:test';

import type { CompiledDesign, EnvironmentObject, SimulationResult } from '@repo/types';

import { fourBarProblems, plan, platformTravel } from './requirements.ts';

type Design = Pick<CompiledDesign, 'parts' | 'joints'>;

/** A design from its fixed parts, its moving parts and the pairs its hinges connect. The first hinge has the motor. */
function build(fixed: string[], moving: string[], pairs: [string, string][]) {

    return {
        parts: [...fixed.map((id) => ({ id, motion: 'fixed' })), ...moving.map((id) => ({ id, motion: 'dynamic' }))],
        joints: pairs.map(([partA, partB], i) => ({ id: 'j' + i, type: 'revolute', partA, partB, ...(i ? {} : { motor: { velocity: 1, maxForce: 1 } }) })),
    } as unknown as Design;
}

const links: [string, string][] = [
    ['base', 'crank'],
    ['crank', 'coupler'],
    ['coupler', 'rocker'],
    ['rocker', 'base'],
];

const request = 'Design a four-bar windshield wiper with a motor';

test('a complete four-bar mechanism has no problems, and other requests are not checked', () => {

    assert.deepEqual(fourBarProblems(build(['base'], ['crank', 'coupler', 'rocker'], links), request), []);
    assert.deepEqual(fourBarProblems(build([], ['box'], []), 'Design a box'), []);
});

test('a four-bar mechanism needs its hinges and a driven wiper needs a motor', () => {

    const bare = build(['base'], ['crank'], []);

    assert.deepEqual(fourBarProblems(bare, request), ['Complete all four hinges of the four-bar mechanism.', 'Drive the crank with a revolute motor.']);
});

test('linked parts that hang free of the support are named', () => {

    const design = build(['base'], ['crank', 'coupler', 'rocker', 'arm', 'blade'], [...links, ['arm', 'blade']]);

    assert.deepEqual(fourBarProblems(design, request), ['Connect arm to the linkage and its fixed support.', 'Connect blade to the linkage and its fixed support.']);
});

test('a load without a joint and a mechanism on a moving vehicle are fine', () => {

    assert.deepEqual(fourBarProblems(build(['base'], ['crank', 'coupler', 'rocker', 'crate'], links), 'A four-bar lift that raises a crate'), []);

    const car = build([], ['base', 'crank', 'coupler', 'rocker', 'wheel'], [...links, ['base', 'wheel']]);

    assert.deepEqual(fourBarProblems(car, 'A car with four bar suspension'), []);
});

/** The distance that a driving request is judged by. */
function distanceIn(requirements: string) {

    const { objectives } = plan({ task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    return objectives.find(({ metric }) => metric === 'forwardDistance')?.target;
}

test('the distance to travel is not mistaken for the size of something else', () => {

    for (const requirements of [
        'Build a 1 metre long walking vehicle that travels 5 metres within 20 seconds',
        'Build a walking vehicle with a length of 1 m that travels 5 metres within 20 seconds',
        'Build a 1.2 m rover that travels 5 metres within 20 seconds',
        'Build a rover that drives over a 0.3 m gap and a step of 0.2 m and covers 5 m within 20 seconds',
        'Build a rover that travels with drift under 0.5 m for 5 m within 20 seconds',
        'Build a 1 m tall rover that drives along a 5 m long track within 20 seconds',
        'Build a car. 5 m within 20 seconds is what it has to drive',
    ])
        assert.equal(distanceIn(requirements), 5, requirements);

    // The size of the vehicle is no distance, so there is nothing to judge.
    assert.equal(distanceIn('Build a 1 metre long vehicle that drives within 20 seconds'), undefined);
});

const flat = { x: 0, y: 0, z: 0, w: 1 };

/** A platform that starts at X = 3 m with its top 0.5 m above the ground. */
const platform = [
    { id: 'platform', shape: { type: 'box', size: { x: 30, y: 0.2, z: 3 } }, transform: { position: { x: 18, y: 0.4, z: 0 }, rotation: flat } },
] as EnvironmentObject[];

/** A chassis of 10 cm whose body reaches from `low` up, seen from its own origin. */
function chassis(low: number) {

    const vertices = [low, low + 0.1].flatMap((y) => [-0.3, 0.3].flatMap((x) => [-0.1, 0.1].map((z) => ({ x, y, z }))));

    return { parts: [{ id: 'chassis', mesh: { vertices, triangles: [] } }] } as unknown as CompiledDesign;
}

/** A run that ends with the origin of the chassis at this place. */
function run(x: number, y: number, { contacts = ['platform'], rotation = flat, before = ['ground', 'ramp'] } = {}) {

    return {
        frames: [{ environmentContacts: before }, { environmentContacts: contacts, transforms: { chassis: { position: { x, y, z: 0 }, rotation } } }],
    } as unknown as SimulationResult;
}

const near = (value: number, expected: number) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} instead of ${expected}`);

test('a rover on the platform counts wherever the origin of its chassis is', () => {

    // The same body, 5 to 15 cm above the platform: drawn around its origin, drawn in place above the ground, and hanging below its origin.
    near(platformTravel(run(7.5, 0.6), platform, chassis(-0.05)), 4.5);
    near(platformTravel(run(7.5, 0.499), platform, chassis(0.051)), 4.5);
    near(platformTravel(run(7.5, 1), platform, chassis(-0.45)), 4.5);
});

test('a chassis below the top of the platform does not count, not even with its origin above it', () => {

    assert.equal(platformTravel(run(7.5, 0.4), platform, chassis(-0.05)), 0);
    assert.equal(platformTravel(run(7.5, 0.8), platform, chassis(-0.45)), 0);
    // On its back, so a body that is drawn above its origin is now below it.
    assert.equal(platformTravel(run(7.5, 0.52, { rotation: { x: 0, y: 0, z: 1, w: 0 } }), platform, chassis(0.05)), 0);
});

test('a rover has to climb the course and end in contact with the platform', () => {

    assert.equal(platformTravel(run(7.5, 0.6, { before: ['ground'] }), platform, chassis(-0.05)), 0);
    assert.equal(platformTravel(run(7.5, 0.6, { contacts: [] }), platform, chassis(-0.05)), 0);
    assert.equal(platformTravel(run(2.5, 0.6), platform, chassis(-0.05)), 0);
    assert.equal(platformTravel(run(7.5, 0.6), [], chassis(-0.05)), 0);
});
