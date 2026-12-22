import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CompiledDesign, Vector3 } from '@repo/types';

import { summarizeDesign } from './summary.ts';

/** A closed box with one corner at the origin, sizes in metres. */
function box(x: number, y: number, z: number) {

    const vertices: Vector3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: i & 1 ? x : 0, y: i & 2 ? y : 0, z: i & 4 ? z : 0 }));

    const triangles: [number, number, number][] = [
        [0, 2, 1],
        [1, 2, 3],
        [4, 5, 6],
        [5, 7, 6],
        [0, 1, 4],
        [1, 5, 4],
        [2, 6, 3],
        [3, 6, 7],
        [0, 4, 2],
        [2, 4, 6],
        [1, 3, 5],
        [3, 7, 5],
    ];

    return { vertices, triangles };
}

test('a summary gives placed sizes in mm, masses in g and joints in world coordinates', () => {

    const quarter = Math.SQRT1_2;

    const steel = { name: 'Steel', density: 7850, friction: 0.5 };

    const design = {
        assembly: { name: 'Arm', groups: [] },
        parts: [
            // 100 × 20 × 10 mm, turned 90° around z, so its length points up.
            {
                id: 'arm',
                name: 'Arm',
                motion: 'dynamic',
                material: steel,
                mesh: box(0.1, 0.02, 0.01),
                colliders: [],
                transform: { position: { x: 0.05, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: quarter, w: quarter } },
            },
            {
                id: 'base',
                name: 'Base',
                motion: 'fixed',
                material: steel,
                mesh: box(0.05, 0.01, 0.01),
                colliders: [],
                transform: { position: { x: 0, y: -0.01, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            },
        ],
        joints: [
            {
                id: 'hinge',
                type: 'revolute',
                partA: 'arm',
                partB: 'base',
                frameA: { position: { x: 0.1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
                frameB: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
                axis: { x: 0, y: 0, z: 1 },
            },
        ],
    } as unknown as CompiledDesign;

    const summary = summarizeDesign(design);

    const [arm] = summary.parts;

    assert.deepEqual(arm.sizeMm, [100, 20, 10]);
    assert.deepEqual(arm.boundsMm, { min: [30, 0, 0], max: [50, 100, 10] });
    assert.equal(arm.massG, 157);
    assert.deepEqual(summary.sizeMm, [50, 110, 10]);
    assert.equal(summary.massG, 196.3);
    // The far end of the turned arm is straight above its origin.
    assert.deepEqual(summary.joints, [{ id: 'hinge', type: 'revolute', parts: ['arm', 'base'], atMm: [50, 100, 0], axis: { x: 0, y: 0, z: 1 } }]);
});
