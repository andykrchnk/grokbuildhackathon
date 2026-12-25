import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { CompiledDesign, Joint, MeshData } from '@repo/types';

import { $$cad } from './index.ts';
import { at, box, joined, model, tube } from './testing.ts';

const warnings = (base: MeshData) =>
    $$cad.inspectDesign({
        ...model({ base: { mesh: base }, rest: { mesh: box([0, 0, 0], [5, 5, 5]) } }, [{ id: 'weld', type: 'fixed', partA: 'base', partB: 'rest', frameA: at(), frameB: at() }]),
    } as CompiledDesign).warnings;

const plate = box([-22, 0, -45], [50, 6, 45]);

test('the warning about a loose solid says where the solid is, in the millimetres of design.ts', () => {

    const loose = warnings(joined(plate, box([-48, 0, -10], [-42, 32, 10])));

    assert.deepEqual(
        loose.filter((text) => text.includes('disconnected')),
        [
            'base: disconnected solids, 1 loose at x -48 to -42, y 0 to 32, z -10 to 10 mm (20 mm of air between its (-42, 2.3, -10) and the main body at (-22, 2.3, -10)). ' +
                'Fuse each of them to the rest of the part with positive overlap.',
        ],
    );

    assert.equal(
        warnings(plate).some((text) => text.includes('disconnected')),
        false,
    );
});

test('many loose solids are counted, and the largest three are placed', () => {

    const crumbs = [1, 2, 3, 4].map((size) => box([100 * size, 0, 0], [100 * size + size, size, size]));

    const [text] = warnings(joined(...crumbs, plate)).filter((warning) => warning.includes('disconnected'));

    assert.match(text, /4 loose at x 400 to 404, y 0 to 4, z 0 to 4 mm \(350 mm of air .*\); x 300 to 303, .*; x 200 to 202, .* mm \(150 mm .*\); and more\./);
});

test('a loose solid that touches the body, or stands in a bore of it, hears how little is missing', () => {

    const gap = (mesh: MeshData) => /\(.+\)(?=\. Fuse)/.exec(warnings(mesh).find((text) => text.includes('disconnected')) ?? '')?.[0];

    assert.match(gap(joined(plate, box([50.000001, 0, 0], [60, 5, 5]))) ?? '', /^\(it only touches the main body at \(50, /);
    // The usual mistake: a pin drawn into the bore it was meant to close.
    assert.match(gap(joined(tube(3.2, 9, 20), tube(0, 3, 20))) ?? '', /^\(0\.(2|19|18) mm of air between its \(/);

    const hollow = (outer: MeshData, { vertices, triangles }: MeshData) => joined(outer, { vertices, triangles: triangles.map(([a, b, c]) => [a, c, b]) });

    // The cavity of a loose block belongs to that block, and a block in a cavity of the body is loose too.
    assert.match(gap(joined(plate, hollow(box([150, 0, 0], [170, 20, 20]), box([153, 3, 3], [167, 17, 17])))) ?? '', /^\(100 mm of air .* the main body at \(50, /);
    assert.match(gap(joined(hollow(box([0, 0, 0], [60, 60, 60]), box([10, 10, 10], [50, 50, 50])), box([15, 15, 15], [40, 40, 40]))) ?? '', /^\(5 mm of air /);
});

test('a loose solid in a part that is too detailed to measure in time is still named', (t) => {

    let now = 0;

    t.mock.method(performance, 'now', () => (now += 150));

    const [text] = warnings(joined(plate, box([-48, 0, -10], [-42, 32, 10])));

    assert.equal(text, 'base: disconnected solids, 1 loose at x -48 to -42, y 0 to 32, z -10 to 10 mm. Fuse each of them to the rest of the part with positive overlap.');
});

test('a hinge without a pin or a bore says what each part has around its axis', () => {

    const hinge = (pin: MeshData, hub: MeshData) =>
        $$cad.inspectDesign(
            model({ pin: { mesh: pin }, hub: { mesh: hub } }, [
                { id: 'hinge', type: 'revolute', partA: 'pin', partB: 'hub', axis: { x: 0, y: 0, z: 1 }, frameA: at(0, 0, 5), frameB: at(0, 0, 5) },
            ]) as CompiledDesign,
        ).warnings;

    const [good, bore] = [tube(0, 3, 20), tube(3.2, 9, 20)];

    assert.deepEqual(hinge(good, bore), []);

    assert.match(
        hinge(bore, bore)[0] ?? '',
        /^hinge \(pin \/ hub\): around the axis at the anchor, pin has a bore of radius 3\.2 mm and hub has a bore of radius 3\.2 mm\. It takes a solid pin/,
    );
    assert.match(hinge(good, good)[0] ?? '', /pin has solid material of radius 3 mm and hub has solid material of radius 3 mm/);
    assert.match(hinge(good, box([50, 50, 0], [60, 60, 20]))[0] ?? '', /hub has nothing\./);
    assert.deepEqual(hinge(bore, good), []);
    assert.match(hinge(good, box([10, -90, 0], [20, 90, 20]))[0] ?? '', /hub has material on one side only\./);
    assert.match(hinge(good, box([-10, -20, 0], [10, 20, 20]))[0] ?? '', /hub has solid material that is not round, 10\.1 to 21\.6 mm to its surface\./);
});

test('checking the joints ends when its time is over, and the design is not taken for a good one', (t) => {

    const joints = Array.from({ length: 20 }, (_, i): Joint => ({
        id: 'hinge-' + i,
        type: 'revolute',
        partA: 'pin',
        partB: 'hub',
        axis: { x: 0, y: 0, z: 1 },
        frameA: at(),
        frameB: at(),
    }));

    const design = model({ pin: { mesh: tube(0, 5, 20) }, hub: { mesh: tube(5.2, 12, 10) } }, joints) as CompiledDesign;

    let now = 0;

    t.mock.method(performance, 'now', () => now++);

    assert.deepEqual($$cad.inspectDesign(design, 1e9).warnings, []);
    assert.deepEqual($$cad.inspectDesign(design, 5).warnings, ['Only 4 of 20 joints could be checked in time. Use fewer joints, or simplify the parts they connect.']);
});
