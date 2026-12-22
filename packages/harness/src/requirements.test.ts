import assert from 'node:assert/strict';
import test from 'node:test';

import type { CompiledDesign } from '@repo/types';

import { fourBarProblems } from './requirements.ts';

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
