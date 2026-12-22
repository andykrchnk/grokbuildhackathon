import assert from 'node:assert/strict';
import { test } from 'node:test';

import { $$world } from '@repo/physics';
import type { CompiledDesign, Environment } from '@repo/types';

// Runs in its own process, because only the very first start of the engine can go wrong.
test('worlds made while the engine starts do not share memory', async () => {

    const environment: Environment = { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] };

    const corner = [0, 0.01];

    const vertices = corner.flatMap((x) => corner.flatMap((y) => corner.map((z) => ({ x, y, z }))));

    const transform = { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const design: CompiledDesign = {
        assembly: { name: 'Drop', groups: [] },
        joints: [],
        parts: [
            {
                id: 'block',
                name: 'Block',
                motion: 'dynamic',
                material: { name: 'Steel', density: 7850, friction: 0.5 },
                transform,
                mesh: { vertices, triangles: [[0, 1, 2]] },
                colliders: [{ type: 'box', size: { x: 0.01, y: 0.01, z: 0.01 } }],
            },
        ],
    };

    const open = async () => $$world.create({ runtime: await $$world.initialize(), environment, design, config: { timeStep: 1 / 60, steps: 60 } });

    const [moved, still] = await Promise.all([open(), open()]);

    const start = $$world.simulate(still).frames[0].transforms.block.position.y;

    for (let i = 0; i < 30; i++) $$world.step(moved);

    assert.equal(start, 1);
    $$world.dispose(moved);

    // Freeing one world must leave the other one usable.
    $$world.reset(still);
    assert.ok($$world.step(still).transforms.block.position.y > 0.99);
    $$world.dispose(still);
});
