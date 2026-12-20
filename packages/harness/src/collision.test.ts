import { test } from 'node:test';
import assert from 'node:assert/strict';

import { $$cad } from '@repo/cad';

import { $$harness, $$program } from './index.ts';

function source(collision?: string) {

    return $$cad.validateSource({
        design: `import { makeBox } from 'replicad';
        export function design(){
            const rack=makeBox([-50,-20,-10],[50,20,10]).cut(makeBox([-15,-10,-11],[15,21,11]));
            return {rack};
        }`,
        assembly: {
            version: 1,
            name: 'Tooth gap',
            parts: [
                {
                    id: 'rack',
                    name: 'Rack',
                    geometry: 'rack',
                    motion: 'dynamic',
                    collision,
                    material: { name: 'Steel', density: 7800, friction: 0.2 },
                    transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
                },
            ],
            joints: [],
        },
    });
}

test('layered collision rejects unsupported solids instead of silently filling gaps', async () => {

    assert.throws(() => source('invented'), /collision/);

    const tetrahedron = { vertices: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10], triangles: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] };

    await assert.rejects($$cad.compileDesign({ run: async () => [tetrahedron] }, source('layered')), /Layered collision/);
});

test('a moving rack admits a free box between its teeth while retaining solid flank contacts', { skip: process.env.CAD_INTEGRATION !== '1' }, async () => {

    const sandbox = $$harness.createSandbox();

    const design = await sandbox.compile(source('layered'));

    assert.ok(design.parts[0].colliders.length > 1);
    assert.ok(design.parts[0].colliders.every((c) => c.type === 'convexHull'));

    const { frames } = await $$program.run({
        design,
        environment: { gravity: { x: 0, y: 0, z: 0 }, objects: [] },
        program: {
            timeStep: 1 / 240,
            probes: [{ id: 'flank', partA: 'rack', partB: 'block' }],
            operations: [
                { type: 'spawn', partId: 'block', size: { x: 0.01, y: 0.01, z: 0.01 }, position: { x: 0, y: 0.005, z: 0 }, density: 1000, friction: 0.3 },
                { type: 'wait', seconds: 0.1 },
                { type: 'force', partId: 'block', force: { x: 0.01, y: 0, z: 0 }, seconds: 0.1 },
            ],
        },
    });

    assert.ok(frames.slice(0, 25).every((f) => f.forces?.flank === 0));
    assert.ok(frames.slice(25).some((f) => (f.forces?.flank ?? 0) > 0));

    const { rack, block } = frames[48].transforms;

    assert.ok(rack.position.x > 0);
    assert.ok(Math.abs(block.position.x - rack.position.x - 0.01) < 0.002);
});

test('millimetre compound inertia gives a predictable speed under a centered force', { skip: process.env.CAD_INTEGRATION !== '1' }, async () => {

    const design = await $$harness.createSandbox().compile(source('layered'));

    const { frames } = await $$program.run({
        design,
        environment: { gravity: { x: 0, y: 0, z: 0 }, objects: [] },
        program: { timeStep: 1 / 240, operations: [{ type: 'force', partId: 'rack', force: { x: 0.4836, y: 0, z: 0 }, seconds: 0.5 }] },
    });

    // (100 × 40 − 30 × 30) × 20 mm³ of steel weighs 0.4836 kg.
    const pose = frames[120].transforms.rack;

    assert.ok(Math.abs(pose.position.x - 0.125) < 0.002);
    assert.ok(Math.abs(pose.rotation.w - 1) < 1e-6);
});
