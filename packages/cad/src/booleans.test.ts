import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import * as r from 'replicad';

import { PACKAGE_ROOT } from './compiler-process.ts';

const { computeOnce } = await import(PACKAGE_ROOT + 'runner/booleans.mjs');

const init = createRequire(import.meta.url)('replicad-opencascadejs');

const BUILDERS = ['BRepAlgoAPI_Fuse', 'BRepAlgoAPI_Cut', 'BRepAlgoAPI_Common'];

/** A kernel that counts how often it really computes a boolean: when a builder gets two shapes, and in Build(). */
async function kernel() {

    const oc = await (init.default ?? init)({ print: () => {} });

    const count = { computed: 0 };

    const { prototype } = oc.BRepAlgoAPI_BooleanOperation;

    // A proxy, because the kernel keeps what it knows about a method on the function itself.
    prototype.Build = new Proxy(prototype.Build, {
        apply(build, builder, args) {

            count.computed++;

            return Reflect.apply(build, builder, args);
        },
    });

    for (const name of BUILDERS) {

        oc[name] = new Proxy(oc[name], {
            construct(Native, shapes) {

                if (shapes.length === 2) count.computed++;

                return new Native(...shapes);
            },
        });
    }

    return { oc, count };
}

const { oc, count } = await kernel();

r.setOC(oc);

const block = () => r.makeBox([0, 0, 0], [40, 30, 10]);

const pin = (x: number) => r.makeCylinder(4, 30, [x, 15, -10]);

const solid = (shape: r.AnyShape) => shape as r.Shape3D;

/** Every way in which a design joins solids, how many booleans that takes and in how many of them replicad changes a setting before Build(). */
const designs: Record<string, { make: () => r.AnyShape; booleans: number; changed?: number }> = {
    fuse: { make: () => block().fuse(pin(10)).fuse(pin(30)), booleans: 2 },
    cut: { make: () => block().cut(pin(10)).cut(pin(40)), booleans: 2 },
    intersect: { make: () => block().intersect(r.makeSphere(25)), booleans: 1 },
    'not simplified': { make: () => block().fuse(r.makeBox([40, 0, 0], [60, 30, 10]), { simplify: false }), booleans: 1 },
    'common face': { make: () => block().fuse(r.makeBox([40, 0, 0], [60, 30, 10]), { optimisation: 'commonFace' }), booleans: 1, changed: 1 },
    'same face': { make: () => block().fuse(r.makeBox([40, 0, 0], [60, 30, 10]), { optimisation: 'sameFace' }), booleans: 1, changed: 1 },
    'cut by a plane': { make: () => solid(block().cut(pin(20))).cutPlane('XY', 4) as r.AnyShape, booleans: 2 },
    split: { make: () => block().split('YZ', 15).positive as r.AnyShape, booleans: 0 },
    drawing: { make: () => solid(r.drawRectangle(40, 30).cut(r.drawCircle(5)).sketchOnPlane('XZ').extrude(6)).cut(pin(0)), booleans: 1 },
};

function look(make: () => r.AnyShape) {

    count.computed = 0;

    const shape = make();

    const { computed } = count;

    const { vertices, triangles } = shape.mesh({ tolerance: 0.1, angularTolerance: 0.18 });

    return { computed, solid: { volume: r.measureVolume(solid(shape)), bounds: shape.boundingBox.bounds, vertices, triangles } };
}

const lookAtAll = () => Object.entries(designs).map(([name, { make }]) => [name, look(make)] as const);

// The order matters: the plain kernel first, and then the same kernel with the wrapper of the runner.
const plain = new Map(lookAtAll());

const { BRepAlgoAPI_Splitter } = oc;

computeOnce(oc);

test('replicad still computes every boolean twice by itself', () => {

    // When this fails after an update of replicad, look at runner/booleans.mjs again. It may no longer be needed.
    for (const [name, { booleans }] of Object.entries(designs)) assert.equal(plain.get(name)!.computed, 2 * booleans, name);
});

test('the runner computes every boolean once and gets the same solids', () => {

    for (const [name, found] of lookAtAll()) {

        const { booleans, changed = 0 } = designs[name];

        const expected = plain.get(name)!.solid;

        assert.equal(found.computed, booleans + changed, name);
        assert.ok(Math.abs(found.solid.volume - expected.volume) < 1e-9 * expected.volume, name + ': ' + found.solid.volume + ' instead of ' + expected.volume);
        assert.equal(found.solid.triangles.length, expected.triangles.length, name);
        assert.deepEqual(found.solid.triangles, expected.triangles, name);

        for (const [i, value] of expected.vertices.entries()) assert.ok(Math.abs(found.solid.vertices[i] - value) < 1e-9, name);

        for (const [i, value] of expected.bounds.flat().entries()) assert.ok(Math.abs(found.solid.bounds.flat()[i] - value) < 1e-9, name);
    }
});

test('a changed setting computes again, and the builder stays the one of the kernel', () => {

    const box = (size: number) => new oc.BRepPrimAPI_MakeBox(size, size, size).Shape();

    const computations = (use: () => void) => {

        const before = count.computed;

        use();

        return count.computed - before;
    };

    const builder = new oc.BRepAlgoAPI_Cut(box(10), box(5));

    assert.equal(
        computations(() => builder.Build()),
        0,
    );
    assert.equal(builder.HasErrors(), false);
    assert.equal(builder.IsDone(), true);

    for (const change of [() => builder.SetFuzzyValue(0.001), () => builder.SetGlue(oc.BOPAlgo_GlueEnum.BOPAlgo_GlueOff), () => builder.SimplifyResult(true, true, 0.001)]) {

        change();
        assert.equal(
            computations(() => builder.Build()),
            1,
        );
    }

    builder.delete();
    assert.equal(builder.isDeleted(), true);
    assert.throws(() => builder.Shape(), /deleted/);

    // Without shapes the constructor computes nothing, so its Build() has to.
    const empty = new oc.BRepAlgoAPI_Fuse();

    const [bodies, tools] = [box(10), box(5)].map((shape) => {

        const list = new oc.NCollection_List_TopoDS_Shape();

        list.Append(shape);

        return list;
    });

    empty.SetArguments(bodies);
    empty.SetTools(tools);
    assert.equal(
        computations(() => empty.Build()),
        1,
    );
    assert.equal(empty.IsDone(), true);

    assert.equal(oc.BRepAlgoAPI_Splitter, BRepAlgoAPI_Splitter);
});

test('a boolean that cannot work fails as before', () => {

    const nothing = r.makeBox([1, 1, 1], [2, 2, 2]).cut(r.makeBox([0, 0, 0], [3, 3, 3]));

    assert.equal(nothing.solids.length, 0);

    const used = pin(10);

    used.translate([1, 0, 0]);
    // The runner turns this text into advice for the designer.
    assert.throws(() => block().fuse(used), /has been deleted/);
});
