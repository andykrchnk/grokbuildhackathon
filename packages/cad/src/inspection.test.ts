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
        ['base: disconnected solids, 1 loose at x -48 to -42, y 0 to 32, z -10 to 10 mm. Fuse each of them to the rest of the part with positive overlap.'],
    );

    assert.equal(
        warnings(plate).some((text) => text.includes('disconnected')),
        false,
    );
});

test('many loose solids are counted, and the largest three are placed', () => {

    const crumbs = [1, 2, 3, 4].map((size) => box([100 * size, 0, 0], [100 * size + size, size, size]));

    const [text] = warnings(joined(...crumbs, plate)).filter((warning) => warning.includes('disconnected'));

    assert.match(text, /4 loose at x 400 to 404, y 0 to 4, z 0 to 4; x 300 to 303, .*; x 200 to 202, .* mm; and more\./);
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
