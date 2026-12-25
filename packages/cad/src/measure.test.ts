import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DesignFormatError, type MeshData, type Transform } from '@repo/types';

import { $$measure } from './index.ts';
import { at, box, cpuMs, model, tube } from './testing.ts';

const cube = box([0, 0, 0], [10, 10, 10]);

const measure = (a: MeshData, b: MeshData, transform?: Transform) => $$measure.between(model({ a: { mesh: a }, b: { mesh: b, transform } }), 'a', 'b');

const near = (actual: number | undefined, expected: number, tolerance = 0.002) =>
    assert.ok(actual !== undefined && Math.abs(actual - expected) <= tolerance, actual + ' is not ' + expected);

test('gaps between boxes are exact, across faces, edges and corners', () => {

    const face = measure(cube, cube, at(13));

    near(face.distanceMm, 3);
    near(face.pointA[0], 10);
    near(face.pointB[0], 13);
    assert.equal(face.overlap, false);
    assert.equal(face.depthMm, undefined);
    near(measure(cube, cube, at(13, 14)).distanceMm, 5);
    near(measure(cube, cube, at(12, 13, 16)).distanceMm, 7);

    // A corner that points at a face.
    const turned = measure(cube, box([-5, -5, 0], [5, 5, 10]), at(10 + 5 * Math.SQRT2 + 1.5, 5, 0, [0, 0, 1], 45));

    near(turned.distanceMm, 1.5);
    assert.equal(turned.overlap, false);
});

test('touching is not overlapping', () => {

    for (const transform of [at(10), at(10, 3, 2), at(9.995, 3, 1)]) {

        const { distanceMm, overlap } = measure(cube, cube, transform);

        near(distanceMm, 0);
        assert.equal(overlap, false);
    }
});

test('overlaps report how deep one solid reaches into the other', () => {

    const shallow = measure(cube, cube, at(8, 3, 1));

    assert.deepEqual([shallow.distanceMm, shallow.overlap], [0, true]);
    near(shallow.depthMm, 2, 0.05);
    near(measure(cube, cube, at(9.98, 3, 1)).depthMm, 0.02);

    // Crossing bars: no corner of either lies inside the other.
    near(measure(box([-50, -5, -5], [50, 5, 5]), box([-5, -50, -5], [5, 50, 5])).depthMm, 5, 0.1);
});

test('a solid hidden inside another is an overlap, a part in a cavity is not', () => {

    const inside = measure(box([-20, -20, -20], [20, 20, 20]), box([-5, -5, -5], [5, 5, 5]), at(0, 0, 0, [0, 0, 1], 90));

    assert.equal(inside.overlap, true);
    near(inside.depthMm, 15, 0.05);
    // The same place twice.
    assert.equal(measure(cube, structuredClone(cube)).overlap, true);

    const cavity = measure(tube(10, 14, 60), tube(0, 6, 30));

    assert.equal(cavity.overlap, false);
    near(cavity.distanceMm, 4, 0.005);
});

test('a pin in a bore keeps its radial clearance whatever the facets and the angle', () => {

    for (const [segments, degrees] of [
        [72, 0],
        [72, 2.5],
        [40, 13],
        [180, 7],
    ]) {

        const { distanceMm, overlap } = measure(tube(5.2, 12, 10, 72), tube(0, 5, 20, segments), at(0, 0, 0, [0, 0, 1], degrees));

        assert.equal(overlap, false);
        near(distanceMm, 0.2, 0.01);
    }

    // The same pair somewhere else in space.
    const placed = model({ hub: { mesh: tube(5.2, 12, 10), transform: at(120, -40, 7, [1, 0, 0], 90) }, pin: { mesh: tube(0, 5, 20), transform: at(120, -40, 7, [1, 0, 0], 90) } });

    near($$measure.between(placed, 'hub', 'pin').distanceMm, 0.2, 0.01);

    // Moved off centre by 0.15 the gap closes to 0.05. By 0.4 the pin cuts 0.2 into the hub.
    near(measure(tube(5.2, 12, 10), tube(0, 5, 20), at(0.15)).distanceMm, 0.05, 0.01);

    const pressed = measure(tube(5.2, 12, 10), tube(0, 5, 20), at(0.4));

    assert.equal(pressed.overlap, true);
    near(pressed.depthMm, 0.2, 0.02);

    // A press fit of equal radii touches.
    assert.equal(measure(tube(5, 12, 10, 60), tube(0, 5, 20, 84)).overlap, false);
});

const linkage = model(
    {
        frame: { mesh: cube },
        arm: { mesh: cube, transform: at(10.4) },
        far: { mesh: cube, transform: at(60) },
        clash: { mesh: cube, transform: at(0, 9) },
    },
    [{ id: 'elbow', type: 'fixed', partA: 'arm', partB: 'frame', frameA: at(), frameB: at() }],
);

test('clearances list close pairs with the worst first and name their joint', () => {

    assert.deepEqual($$measure.clearances(linkage), [
        { parts: ['frame', 'clash'], distanceMm: 0, overlap: true, depthMm: 1 },
        { parts: ['frame', 'arm'], joint: 'elbow', distanceMm: 0.4, overlap: false },
        { parts: ['arm', 'clash'], distanceMm: 0.4, overlap: false },
    ]);
    assert.deepEqual(
        $$measure.clearances(linkage, { parts: ['far'], limitMm: 45 }).map(({ parts, distanceMm }) => [...parts, distanceMm]),
        [['arm', 'far', 39.6]],
    );
});

test('pairs without a joint are not lost behind many that have one', () => {

    const bolts = Array.from({ length: 45 }, (_, i) => 'bolt' + i);

    const plate = model(
        {
            plate: { mesh: box([0, 0, 0], [500, 10, 40]) },
            cover: { mesh: cube, transform: at(480, 8) },
            ...Object.fromEntries(bolts.map((id, i) => [id, { mesh: box([0, 0, 0], [5, 20, 5]), transform: at(i * 10, 5) }])),
        },
        bolts.map((id) => ({ id: 'weld-' + id, type: 'fixed', partA: 'plate', partB: id, frameA: at(), frameB: at() })),
    );

    assert.equal(
        $$measure.clearances(plate, { limitMm: 0 }).some(({ joint }) => !joint),
        false,
    );
    assert.deepEqual($$measure.clearances(plate, { limitMm: 0, unjointed: true }), [{ parts: ['plate', 'cover'], distanceMm: 0, overlap: true, depthMm: 2 }]);
});

test('clearances keep the worst value over all poses, counted from 1', () => {

    const poses = [5, 0.5, -2, 3].map((gap) => ({ far: at(20.4 + gap) }));

    const pair = $$measure.clearances(linkage, { parts: ['far'], poses });

    assert.deepEqual(pair, [{ parts: ['arm', 'far'], distanceMm: 0, overlap: true, depthMm: 2, atPose: 3 }]);
    near($$measure.between(linkage, 'arm', 'far', poses[1]).distanceMm, 0.5);
});

test('unknown and identical parts are rejected', () => {

    assert.throws(
        () => $$measure.between(linkage, 'frame', 'leg'),
        (error) => error instanceof DesignFormatError && /Unknown part leg\. The design has frame, arm, far, clash\./.test(error.message),
    );
    assert.throws(() => $$measure.between(linkage, 'arm', 'arm'), DesignFormatError);
    assert.throws(() => $$measure.clearances(linkage, { parts: ['leg'] }), DesignFormatError);
});

test('measuring gives up when its time is over and says what to do instead', () => {

    const refuses = (maxMs: number | undefined, options: object, message: RegExp) =>
        assert.throws(
            () => $$measure.clearances(linkage, { maxMs, ...options }),
            (error) => error instanceof DesignFormatError && message.test(error.message),
        );

    refuses(0, {}, /^Too many parts are close together to measure them all at once\. Name the parts to check\.$/);
    // Somebody who named them already needs another way out.
    refuses(0, { parts: ['frame'] }, /Measure two of them at a time\.$/);
    assert.throws(
        () => $$measure.between(linkage, 'frame', 'arm', undefined, 0),
        (error) => error instanceof DesignFormatError && /^These two parts are too detailed to measure/.test(error.message),
    );
    assert.equal($$measure.clearances(linkage, { maxMs: 60_000 }).length, 3);
});

test('the time also runs out in the middle of one pair', (t) => {

    // The pin in the middle is equally far from the whole wall, so the search can leave out nothing. The thick one cuts into it.
    const design = model({ hub: { mesh: tube(20, 24, 60, 200) }, pin: { mesh: tube(0, 6, 30, 200) }, thick: { mesh: tube(0, 22, 40, 200) } });

    // This clock moves on by a millisecond whenever somebody looks at it, so the speed of the computer does not matter.
    let now = 0;

    t.mock.method(performance, 'now', () => now++);

    for (const other of ['pin', 'thick']) {

        assert.throws(() => $$measure.between(design, 'hub', other, undefined, 5), DesignFormatError);
        assert.ok($$measure.between(design, 'hub', other, undefined, 1e9));
    }
});

test('forty parts in eight poses stay interactive', () => {

    const parts = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [
            ['pin' + i, { mesh: tube(0, 5, 20, 120), transform: at(i * 24.5) }],
            ['hub' + i, { mesh: tube(5.2, 12, 10, 120), transform: at(i * 24.5) }],
        ]).flat(),
    );

    const poses = Array.from({ length: 8 }, (_, step) => Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['hub' + i, at(i * 24.5, 0, 0, [0, 0, 1], step * (5 + i))])));

    const started = cpuMs();

    // The time limit of the product runs on a clock, which also moves on while other programs have the processor.
    const found = $$measure.clearances(model(parts), { poses, maxMs: 60_000 });

    // The bound leaves room for a slow machine.
    assert.ok(cpuMs() - started < 6000);
    assert.equal(found.length, 39);
    assert.ok(found.every(({ overlap }) => !overlap));
    near(found[0].distanceMm, 0.2, 0.01);
});
