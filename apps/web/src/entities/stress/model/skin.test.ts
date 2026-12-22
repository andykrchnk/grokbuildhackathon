import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Vector3 } from '@repo/types';

import { exaggerationAt } from './bending.ts';
import { describeFace, findFaces, lookFrom, mixAt, moveAt, nearestSpot, outlineFaces, outlineSkin, spotIn, spreadSpots } from './skin.ts';

const near = (found: Vector3 | undefined, wanted: Vector3, reach = 1e-6) =>
    (['x', 'y', 'z'] as const).forEach((axis) => assert.ok(Math.abs(found![axis] - wanted[axis]) < reach, JSON.stringify(found) + ' is not ' + JSON.stringify(wanted)));

const at = (x: number, y: number, z: number): Vector3 => ({ x, y, z });

/** Puts faces with their own points into one mesh, like the mesher does. */
function build(patches: { points: number[][]; triangles: number[][] }[]) {

    const position: number[] = [],
        triangles: number[] = [];

    for (const patch of patches) {

        const first = position.length / 3;

        position.push(...patch.points.flat());
        triangles.push(...patch.triangles.flat().map((i) => i + first));
    }

    return { position, triangles, faces: Array.from(findFaces(position.length / 3, triangles)) };
}

const square = (points: number[][]) => ({
    points,
    triangles: [
        [0, 1, 2],
        [0, 2, 3],
    ],
});

/** 2 × 1 × 1 around the origin. Faces: right, left, top, bottom, front, back. */
const box = build([
    square([
        [1, -0.5, 0.5],
        [1, -0.5, -0.5],
        [1, 0.5, -0.5],
        [1, 0.5, 0.5],
    ]),
    square([
        [-1, -0.5, -0.5],
        [-1, -0.5, 0.5],
        [-1, 0.5, 0.5],
        [-1, 0.5, -0.5],
    ]),
    square([
        [-1, 0.5, 0.5],
        [1, 0.5, 0.5],
        [1, 0.5, -0.5],
        [-1, 0.5, -0.5],
    ]),
    square([
        [-1, -0.5, -0.5],
        [1, -0.5, -0.5],
        [1, -0.5, 0.5],
        [-1, -0.5, 0.5],
    ]),
    square([
        [-1, -0.5, 0.5],
        [1, -0.5, 0.5],
        [1, 0.5, 0.5],
        [-1, 0.5, 0.5],
    ]),
    square([
        [1, -0.5, -0.5],
        [-1, -0.5, -0.5],
        [-1, 0.5, -0.5],
        [1, 0.5, -0.5],
    ]),
]);

/** A round face with a radius of 1 along z from 0 to 4, in 48 steps. The seam has points on both sides. */
function pipe() {

    const steps = 48;

    const points = Array.from({ length: (steps + 1) * 2 }, (_, i) => {

        const angle = (Math.floor(i / 2) / steps) * 2 * Math.PI;

        return [Math.cos(angle), Math.sin(angle), i % 2 ? 4 : 0];
    });

    const triangles = Array.from({ length: steps }, (_, i) => [
        [i * 2, i * 2 + 2, i * 2 + 3],
        [i * 2, i * 2 + 3, i * 2 + 1],
    ]).flat();

    return build([{ points, triangles }]);
}

test('faces are the groups of triangles that share points', () => {

    assert.deepEqual(box.faces, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
});

test('the nearest spot lies on the surface and knows which way it looks', () => {

    const spot = nearestSpot(box, at(0.25, 3, 0.1))!;

    near(spot.at, at(0.25, 0.5, 0.1));
    near(spot.normal, at(0, 1, 0));
    assert.equal(box.faces[spot.triangle], 2);

    // Beyond a corner the corner itself is nearest.
    near(nearestSpot(box, at(5, 5, 5))!.at, at(1, 0.5, 0.5));
    assert.equal(nearestSpot({ position: [], triangles: [], faces: [] }, at(0, 0, 0)), undefined);
});

test('values and movements mix by the share of each corner', () => {

    const spot = nearestSpot(box, at(0.25, 3, 0.1))!;

    const x = Array.from({ length: box.position.length / 3 }, (_, i) => box.position[i * 3]);

    assert.ok(Math.abs(mixAt(box, spot, x) - 0.25) < 1e-9);
    near(moveAt(box, spot, box.position), spot.at);
});

test('a hit on the bent part leads back to the place on the straight one', () => {

    // It sags in the middle and more to the right.
    const move = box.position.map((value, i) => (i % 3 === 1 ? -0.1 * box.position[i - 1] - 0.05 : 0));

    const spot = nearestSpot(box, at(0.4, 3, -0.2))!;

    const by = 3;

    const shift = moveAt(box, spot, move);

    const hit = at(spot.at.x + shift.x * by, spot.at.y + shift.y * by, spot.at.z + shift.z * by);

    const found = spotIn(box, spot.triangle, hit, move, by);

    near(found.at, spot.at);
    near(found.normal, at(0, 1, 0));
    near(spotIn(box, spot.triangle, spot.at).at, spot.at);
});

test('a flat face has a normal, a round one an axis and a radius', () => {

    const flat = describeFace(box, 2);

    near(flat.normal, at(0, 1, 0));
    near(flat.center, at(0, 0.5, 0));
    assert.equal(flat.axis, undefined);

    const round = describeFace(pipe(), 0);

    assert.equal(round.normal, undefined);
    assert.ok(Math.abs(Math.abs(round.axis!.z) - 1) < 1e-6);
    near(round.center, at(0, 0, 2), 1e-3);
    assert.ok(Math.abs(round.half - 2) < 1e-3);
    assert.ok(Math.abs(round.radius - 1) < 5e-3);
});

test('points spread over a face stay on it and apart', () => {

    const spots = spreadSpots(box, 2, 9);

    assert.equal(spots.length, 9);

    for (const spot of spots) {

        assert.ok(Math.abs(spot.at.y - 0.5) < 1e-9);
        assert.ok(Math.abs(spot.at.x) <= 1 && Math.abs(spot.at.z) <= 0.5);
    }

    const gaps = spots.flatMap((a, i) => spots.slice(i + 1).map((b) => Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z)));

    assert.ok(Math.min(...gaps) > 0.3, String(Math.min(...gaps)));
    assert.deepEqual(spreadSpots(box, 99, 9), []);
});

test('outlines follow the edges of the part and not its triangles or its seams', () => {

    // Twelve edges of a box, each drawn once.
    assert.equal(outlineSkin(box).length / 2, 12);
    assert.equal(outlineFaces(box, [2]).length / 2, 4);
    // Nothing continues at the ends of an open pipe, and its seam is smooth.
    assert.equal(outlineSkin(pipe()).length, 0);
});

test('the camera looks at a spot from outside the part', () => {

    const top = lookFrom(box, at(0, 0.5, 0), at(3, 1, 0), 1);

    assert.ok(top.y > 0.7, JSON.stringify(top));
    // From the side the viewer is already on.
    assert.ok(top.x > 0.3, JSON.stringify(top));
    assert.ok(Math.abs(Math.hypot(top.x, top.y, top.z) - 1) < 1e-9);

    const below = lookFrom(box, at(0, -0.5, 0), at(3, 5, 0), 1);

    assert.ok(below.y < -0.7, JSON.stringify(below));
});

test('the drawn bending never leaves the part unrecognisable and never shows less than the truth', () => {

    const field = { reachMm: 0.01, span: at(100, 10, 10) };

    const size = Math.hypot(100, 10, 10);

    assert.ok(exaggerationAt(field) > 1);
    // The same factor for a little more load, so that the bend visibly grows.
    assert.equal(exaggerationAt(field, 1.5), exaggerationAt(field, 1));

    for (const times of [1, 10, 100, 1000]) assert.ok(exaggerationAt(field, times) * times * field.reachMm <= size * 0.3 + 1e-9);

    assert.equal(exaggerationAt({ reachMm: 90, span: field.span }, 5), 1);
    assert.ok(Number.isFinite(exaggerationAt({ reachMm: 0, span: field.span }, 0)));
});
