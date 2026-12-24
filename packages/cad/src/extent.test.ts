import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CompiledDesignZod, DesignPreviewZod, partBox, type CompiledDesign, type Transform } from '@repo/types';

import { $$cad } from './index.ts';
import { at, box, source } from './testing.ts';

process.env.CAD_RUNTIME ??= 'process';

type Placed = Record<string, [geometry: string, transform: Transform]>;

/** Compiles solids written as Replicad code. Parts can reuse a solid in other positions. */
async function compile(solids: Record<string, string>, placed: Placed = {}, runtime = $$cad.initialize()) {

    const keys = Object.keys(solids);

    const body = keys.map((key) => `const ${key} = ${solids[key]};`).join('\n');

    const design = `import * as r from 'replicad';\nexport function design() {\n${body}\nreturn { ${keys.join(', ')} };\n}`;

    const { assembly } = source(design, keys);

    const [part] = assembly.parts;

    const parts = Object.entries(placed).map(([id, [geometry, transform]]) => ({ ...part, id, geometry, transform }));

    return $$cad.compileDesign(runtime, { design, assembly: { ...assembly, parts: [...assembly.parts, ...parts] } });
}

/** The sizes of a part in millimetres, as its transform turns it. */
function sizes({ parts }: CompiledDesign, id: string) {

    const { min, max } = partBox(
        parts.find((part) => part.id === id)!,
        'turned',
    );

    return [max.x - min.x, max.y - min.y, max.z - min.z].map((value) => value * 1000);
}

function near(found: number[], expected: number[], name: string) {

    for (const [axis, value] of expected.entries()) assert.ok(Math.abs(found[axis] - value) < 2e-5, `${name}: ${found} instead of ${expected}`);
}

const sin = (degrees: number) => Math.sin((degrees * Math.PI) / 180);

const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);

test('round solids have their exact size, in every position', { timeout: 60_000 }, async () => {

    const design = await compile(
        {
            pin: 'r.makeCylinder(5, 12)',
            disc: 'r.makeCylinder(30, 8)',
            large: 'r.makeCylinder(60, 8)',
            ball: 'r.makeSphere(20)',
            ring: "r.drawCircle(4).translate([20, 0]).sketchOnPlane('XZ').revolve()",
            oval: "r.drawEllipse(30, 10).sketchOnPlane('XY').extrude(5)",
            wheel: 'r.makeCylinder(30, 8).cut(r.makeCylinder(5, 20, [0, 0, -5])).fillet(1)',
        },
        {
            lying: ['disc', at(100, 20, -7, [1, 0, 0], 90)],
            standing: ['disc', at(0, 0, 0, [0, 1, 0], -90)],
            spun: ['disc', at(0, 0, 0, [0, 0, 1], 37)],
            leaning: ['disc', at(0, 0, 0, [1, 0, 0], 15)],
            rolled: ['ball', at(0, 0, 0, [0.48, 0.6, 0.64], 71)],
            skewed: ['oval', at(0, 0, 0, [0, 0, 1], 20)],
            tilted: ['ring', at(0, 0, 0, [0, 1, 0], 33)],
            upright: ['wheel', at(0, 0, 0, [1, 0, 0], 90)],
        },
    );

    const expected: Record<string, number[]> = {
        pin: [10, 10, 12],
        disc: [60, 60, 8],
        large: [120, 120, 8],
        ball: [40, 40, 40],
        ring: [48, 48, 8],
        oval: [60, 20, 5],
        wheel: [60, 60, 8],
        lying: [60, 8, 60],
        standing: [8, 60, 60],
        spun: [60, 60, 8],
        leaning: [60, 60 * cos(15) + 8 * sin(15), 60 * sin(15) + 8 * cos(15)],
        rolled: [40, 40, 40],
        skewed: [2 * Math.hypot(30 * cos(20), 10 * sin(20)), 2 * Math.hypot(30 * sin(20), 10 * cos(20)), 5],
        tilted: [40 * cos(33) + 8, 48, 40 * sin(33) + 8],
        upright: [60, 8, 60],
    };

    for (const [id, size] of Object.entries(expected)) near(sizes(design, id), size, id);
});

test('extruded round solids have their exact size, also with a chamfer or joined to another one', { timeout: 60_000 }, async () => {

    const design = await compile(
        {
            disc: "r.drawCircle(30).sketchOnPlane('XY').extrude(8)",
            chamfered: "r.drawCircle(30).sketchOnPlane('XY').extrude(8).chamfer(1, (e) => e.inPlane('XY', 8))",
            stepped: "r.drawCircle(30).sketchOnPlane('XY').extrude(8).fuse(r.drawCircle(10).sketchOnPlane('XY').extrude(20))",
        },
        {
            leaning: ['disc', at(0, 0, 0, [1, 0, 0], 15)],
            standing: ['chamfered', at(0, 0, 0, [1, 0, 0], 90)],
            lying: ['stepped', at(0, 0, 0, [0, 1, 0], 90)],
        },
    );

    const expected: Record<string, number[]> = {
        disc: [60, 60, 8],
        chamfered: [60, 60, 8],
        stepped: [60, 60, 20],
        leaning: [60, 60 * cos(15) + 8 * sin(15), 60 * sin(15) + 8 * cos(15)],
        standing: [60, 8, 60],
        lying: [20, 60, 60],
    };

    for (const [id, size] of Object.entries(expected)) near(sizes(design, id), size, id);
});

test('a ring that leans by next to nothing has its exact size', { timeout: 60_000 }, async () => {

    const angles = [0.0001, 0.000566, 0.01, 0.1];

    const design = await compile(
        { ring: "r.drawCircle(3).translate([100, 0]).sketchOnPlane('XZ').revolve()" },
        Object.fromEntries(angles.map((degrees, i): [string, Placed[string]] => ['ring-' + i, ['ring', at(0, 0, 0, [1, 0, 0], degrees)]])),
    );

    for (const [i, degrees] of angles.entries()) near(sizes(design, 'ring-' + i), [206, 200 * cos(degrees) + 6, 200 * sin(degrees) + 6], degrees + ' degrees');
});

test('a rotation with few decimals does not stretch a long part', { timeout: 60_000 }, async () => {

    const lying = (value: number): Transform => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: value, y: 0, z: 0, w: value } });

    const design = await compile({ plate: 'r.makeBox([0, 0, 0], [400, 500, 5])' }, { six: ['plate', lying(0.707107)], five: ['plate', lying(0.70711)] });

    for (const id of ['six', 'five']) {

        near(sizes(design, id), [400, 5, 500], id);

        // The mesh, which designs without an exact size go by.
        const { min, max } = partBox({ ...design.parts.find((part) => part.id === id)!, extent: undefined }, 'turned');

        assert.ok(Math.abs((max.y - min.y) * 1000 - 5) < 1e-4, id);
    }
});

test('a cut away part of a round solid does not count, however the solid is turned', { timeout: 60_000 }, async () => {

    // The kernel's own bounding box is centimetres too large for some of these.
    const angles = [0, 0.05, 0.5, 2, 4, 4.1, 15, 33, 71, 90, 135, 179.7];

    const turned = (geometry: string) => angles.map((degrees, i): [string, Placed[string]] => [geometry + '-' + i, [geometry, at(0, 0, 0, [1, 0, 0], degrees)]]);

    const design = await compile(
        {
            // A ball ground flat by 0.05 mm, and a dome.
            ground: 'r.makeSphere(20).cut(r.makeBox([-30, -30, 19.95], [30, 30, 30]))',
            dome: 'r.makeSphere(20).cut(r.makeBox([-30, -30, -30], [30, 30, 5]))',
        },
        Object.fromEntries([...turned('ground'), ...turned('dome')]),
    );

    /** How far the ball reaches at an angle from the middle of the flat, which starts `edge` degrees away. */
    const reach = (degrees: number, edge: number) => 20 * (degrees < edge ? cos(edge - degrees) : 1);

    for (const [i, degrees] of angles.entries()) {

        const { min, max } = partBox(
            design.parts.find((part) => part.id === 'ground-' + i)!,
            'turned',
        );

        const edge = (Math.acos(19.95 / 20) * 180) / Math.PI;

        near([max.z * 1000, -min.z * 1000], [reach(degrees, edge), reach(180 - degrees, edge)], 'ground ' + degrees);
    }

    for (const [i, degrees] of angles.entries()) {

        const { min, max } = partBox(
            design.parts.find((part) => part.id === 'dome-' + i)!,
            'turned',
        );

        // The dome starts at the height 5 with a circle.
        const edge = (Math.acos(5 / 20) * 180) / Math.PI;

        near([max.z * 1000, -min.z * 1000], [reach(180 - degrees, 180 - edge), reach(degrees, 180 - edge)], 'dome ' + degrees);
    }
});

test('a size survives the way through a saved design', async () => {

    const design = await compile({ disc: 'r.makeCylinder(30, 8)' }, { lying: ['disc', at(0, 0, 0, [1, 0, 0], 90)] });

    const saved = JSON.parse(JSON.stringify(design)) as unknown;

    near(sizes(CompiledDesignZod.parse(saved), 'lying'), [60, 8, 60], 'iteration');
    assert.deepEqual(DesignPreviewZod.parse(saved).parts[1].extent, design.parts[1].extent);
});

test('sizes that do not fit the mesh are left out', async () => {

    const { vertices, triangles } = box([-10, -10, -10], [10, 10, 10]);

    const mesh = { vertices: vertices.flatMap(({ x, y, z }) => [x * 1000, y * 1000, z * 1000]), triangles: triangles.flat() };

    const build = (boxes?: unknown) => compile({ block: 'r.makeBox([0, 0, 0], [1, 1, 1])' }, {}, { run: async () => [{ ...mesh, boxes }] });

    const cube = (half: number) => ({ min: { x: -half, y: -half, z: -half }, max: { x: half, y: half, z: half } });

    // As a solid that bulges out a little between the corners of its mesh.
    assert.ok((await build([cube(10.05)])).parts[0].extent);
    near(sizes(await build([cube(10.05)]), 'block'), [20.1, 20.1, 20.1], 'bulge');

    // Too large, too small, incomplete, from an older runner or no sizes at all: the mesh decides.
    for (const boxes of [[cube(11)], [cube(9.9)], [{ min: { x: -10 } }], [cube(NaN)], [], 'large', null, undefined]) {

        const design = await build(boxes);

        assert.equal(design.parts[0].extent, undefined, JSON.stringify(boxes));
        near(sizes(design, 'block'), [20, 20, 20], JSON.stringify(boxes));
    }
});

test('a design cannot state its own sizes', () => {

    const { design, assembly } = source('export function design() { const disc = makeCylinder(30, 8); return { disc }; }', ['disc']);

    const cube = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };

    const parts = assembly.parts.map((part) => ({ ...part, extent: { own: cube, turned: cube } }));

    assert.throws(() => $$cad.validateSource({ design, assembly: { ...assembly, parts } }), /parts\.0/);
    assert.doesNotThrow(() => $$cad.validateSource({ design, assembly }));
});
