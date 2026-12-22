import assert from 'node:assert/strict';
import { test } from 'node:test';

import { showSafety, type Load, type MeshData, type StressReport, type Vector3 } from '@repo/types';

import { convertLoad, surfaceAt, wayOf, waysOf, withSize, withWay } from './aim.ts';
import { askAbout } from './ask.ts';
import { loadScale, meterAt, stopFor, ticksTo } from './scale.ts';
import { readStress } from './verdict.ts';

const upright = { x: 0, y: 0, z: 0, w: 1 };

/** Turned by 90° around z, so that its own x points up in the design. */
const turned = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

const near = (found: Vector3 | undefined, wanted: Vector3) =>
    (['x', 'y', 'z'] as const).forEach((axis) => assert.ok(Math.abs(found![axis] - wanted[axis]) < 1e-6, JSON.stringify(found) + ' is not ' + JSON.stringify(wanted)));

const force: Load = { id: 'load-1', label: 'Books', kind: 'force', on: [{ x: 0, y: 10, z: 0 }], force: { x: 0, y: -100, z: 0 } };

/** The top and the right side of a 20 mm block. */
const block: MeshData = {
    vertices: [
        { x: -0.01, y: 0.01, z: -0.01 },
        { x: -0.01, y: 0.01, z: 0.01 },
        { x: 0.01, y: 0.01, z: 0.01 },
        { x: 0.01, y: 0.01, z: -0.01 },
        { x: 0.01, y: -0.01, z: 0.01 },
        { x: 0.01, y: -0.01, z: -0.01 },
    ],
    triangles: [
        [0, 1, 2],
        [0, 2, 3],
        [3, 2, 4],
        [3, 4, 5],
    ],
};

/** A shaft of 8 mm along y, 30 mm long, in 24 steps. */
const shaft: MeshData = {
    vertices: Array.from({ length: 25 }, (_, i) => (i * Math.PI) / 12).flatMap((turn) => [0, 0.03].map((y) => ({ x: Math.cos(turn) * 0.004, y, z: Math.sin(turn) * 0.004 }))),
    triangles: Array.from({ length: 24 }, (_, i) => i * 2).flatMap((i): [number, number, number][] => [
        [i, i + 1, i + 3],
        [i, i + 3, i + 2],
    ]),
};

test('the surface under a point says which way is out, and around what it is round', () => {

    near(surfaceAt(block, { x: 3, y: 10, z: 2 }).normal, { x: 0, y: 1, z: 0 });
    near(surfaceAt(block, { x: 10, y: -4, z: 2 }).normal, { x: 1, y: 0, z: 0 });
    assert.equal(surfaceAt(block, { x: 3, y: 10, z: 2 }).axis, undefined);
    assert.deepEqual(surfaceAt({ vertices: block.vertices, triangles: [] }, { x: 0, y: 0, z: 0 }), {});

    const round = surfaceAt(shaft, { x: 4, y: 12, z: 0 });

    assert.ok(round.normal!.x > 0.99);
    assert.ok(Math.abs(round.axis!.y) > 0.9999);

    // So a twist on it turns it around its own middle line.
    const twist = convertLoad({ ...force, on: [{ x: 4, y: 12, z: 0 }] }, 'torque', { ...round, partMm: 30 });

    assert.ok(twist.kind === 'torque' && Math.abs(twist.torque.x) + Math.abs(twist.torque.z) < 1e-9 && twist.torque.y);
});

test('directions follow the design, not the turned part', () => {

    near(waysOf(upright, undefined).down, { x: 0, y: -1, z: 0 });
    near(waysOf(turned, undefined).up, { x: 1, y: 0, z: 0 });
    near(waysOf(turned, { x: 1, y: 0, z: 0 }).push, { x: -1, y: 0, z: 0 });
    assert.equal(waysOf(upright, undefined).push, undefined);
});

test('a load is named by where it points and keeps the name that was picked', () => {

    const ways = waysOf(upright, { x: 0, y: 1, z: 0 });

    assert.equal(wayOf({ x: 0, y: -100, z: 0 }, 'force', ways), 'down');
    assert.equal(wayOf({ x: 0, y: -100, z: 0 }, 'force', ways, 'push'), 'push');
    assert.equal(wayOf({ x: 5, y: 0, z: 0 }, 'force', ways, 'push'), 'right');
    assert.equal(wayOf({ x: 5, y: 5, z: 0 }, 'force', ways), 'custom');
    assert.equal(wayOf({ x: 0, y: -2, z: 0 }, 'torque', ways), 'face');
    assert.equal(wayOf({ x: 0, y: 0, z: -2 }, 'torque', ways), 'forward');
});

test('size and direction change on their own', () => {

    assert.deepEqual(withSize(force, 250), { ...force, force: { x: 0, y: -250, z: 0 } });
    assert.equal(withSize({ ...force, label: 'Hand, 100 N' }, 250).label, undefined);
    assert.deepEqual(withWay(force, { x: 1, y: 0, z: 0 }), { ...force, force: { x: 100, y: 0, z: 0 } });
    assert.deepEqual(withSize({ id: 'a', kind: 'pressure', on: force.on, pressureMPa: -2 }, 3), { id: 'a', kind: 'pressure', on: force.on, pressureMPa: -3 });
});

test('a load of another kind stays in its place with a sensible strength', () => {

    const spot = { normal: { x: 0, y: 1, z: 0 }, partMm: 200 };

    assert.deepEqual(convertLoad(force, 'spot', spot), { ...force, kind: 'spot', radiusMm: 6 });
    assert.deepEqual(convertLoad(force, 'pressure', spot), { id: 'load-1', label: 'Books', on: force.on, kind: 'pressure', pressureMPa: 0.1 });

    const twist = convertLoad(force, 'torque', spot);

    assert.deepEqual(twist, { id: 'load-1', label: 'Books', on: force.on, kind: 'torque', torque: { x: 0, y: 10, z: 0 } });
    assert.deepEqual(convertLoad(twist, 'force', spot), force);
    assert.equal((convertLoad({ ...force, force: { x: 0, y: 9, z: 0 } }, 'pressure', spot) as { pressureMPa: number }).pressureMPa, -0.1);
});

test('the meter leaves room below 1, around the usual limits and far above them', () => {

    assert.deepEqual([0, 0.5, 1, 10, 100, 5000].map(meterAt), [0, 0.125, 0.25, 0.625, 1, 1]);
    assert.ok(meterAt(3) - meterAt(2) > 0.05);
});

test('the readout keeps its width and never rounds a failure up to the limit', () => {

    assert.deepEqual([0.4, 1.999, 2.4, 18.77, 238.3, 1e6, Infinity].map(showSafety), ['0.40', '1.99', '2.40', '18.7', '238', '>1000', '>1000']);
});

test('the load slider passes the set load and both limits exactly and ends a little beyond failure', () => {

    for (const [reach, limit] of [
        [1.2, 2.4],
        [119, 238],
        [0.2, 0.4],
    ]) {

        const scale = loadScale({ reach, limit });

        const { stops, end } = scale;

        assert.deepEqual([stops[0].times, stops.at(-1)!.times], [0, end]);
        assert.ok(end > limit && end >= 3 && end < limit * 1.4 + 3);
        assert.ok(stops.every(({ at, times }, i) => !i || (at > stops[i - 1].at && times > stops[i - 1].times)));

        for (const mark of [1, reach, limit]) assert.ok(Math.abs(stopFor(scale, mark).times - mark) < 1e-6);
        assert.ok(limit / stopFor(scale, limit).times >= 1);
    }

    assert.equal(loadScale({ reach: Infinity, limit: Infinity }).end, 3);
    assert.equal(loadScale({ reach: 5e5, limit: 1e6 }).end, 1000);
});

const report: StressReport = {
    id: 'shelf',
    name: 'Books',
    partId: 'arm',
    requiredSafety: 2,
    holds: [{ id: 'hold-1', on: [{ x: 0, y: 0, z: 0 }], kind: 'fixed' }],
    loads: [force],
    figures: {
        strength: { name: 'Steel S235', youngGPa: 205, poisson: 0.29, limitMPa: 235 },
        peakMPa: 58.75,
        peakBy: 'distortion',
        peakAt: { x: 0, y: 10, z: 5 },
        peakOn: 'Top face',
        safety: 4,
        deflectionMm: 0.2,
        deflectionAt: { x: 100, y: 5, z: 5 },
        applied: { value: 100, unit: 'N' },
        frequenciesHz: [],
        massG: 1,
        volumeMm3: 1,
        sizeMm: 100,
        places: [],
        reactions: [],
        use: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        check: { cells: 1, cellMm: 1, across: 1, change: 0, ms: 1 },
        doubts: [],
    },
    fingerprint: 'a',
    testedAt: '2026-12-22T10:00:00.000Z',
    author: 'user',
    stale: false,
};

test('a sentence about this load speaks of the load that is shown', () => {

    assert.match(readStress(report, 2).sentence, /^It takes 2 times this load/);
    assert.match(readStress(report, 1).sentence, /^It takes 4 times this load/);
});

test('a scale gets a few round ticks', () => {

    assert.deepEqual(ticksTo(0.865), [0, 0.25, 0.5, 0.75]);
    assert.deepEqual(ticksTo(100), [0, 25, 50, 75, 100]);
    assert.deepEqual(ticksTo(0), [0]);
});

test('the message for the agent carries the figures and asks for what is needed', () => {

    assert.match(
        askAbout(report, 'Arm', 'newtons'),
        /^Explain the stress test “Books” of the part Arm .*With 100 N the safety factor is 4 and at least 2 is required\..*58\.8 MPa.*235 MPa/,
    );
    assert.match(
        askAbout({ ...report, requiredSafety: 5, maxDeflectionMm: 0.1 }, 'Arm', 'newtons'),
        /^Make the part Arm strong enough .*at most 0\.1 mm is allowed\..*run the stress test again\.$/,
    );
    assert.match(
        askAbout({ ...report, figures: { ...report.figures, buckling: 0.8 } }, 'Arm', 'newtons'),
        /^Make the part Arm strong enough .*the safety factor against buckling is 0\.8 and at least 2 is required\./,
    );
});
