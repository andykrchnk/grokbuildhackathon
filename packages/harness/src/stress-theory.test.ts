import { test } from 'node:test';
import assert from 'node:assert/strict';

import { judgeStress } from '@repo/types';

import { at, block, force, fork, hold, near, prism, run, tube, turned } from './stress-fixture.ts';

/** Legs of 100 mm side by side on a common foot, 3 mm apart. */
function comb(count: number, leg: number, depth: number) {

    const low = (i: number) => i * (leg + 3);

    const top = low(count - 1) + leg;

    const between = Array.from({ length: count - 1 }, (_, i) => [[115, low(i)], [115, low(i) + leg], [15, low(i) + leg], [15, low(i + 1)]] as const).flat(); // prettier-ignore

    const legs = Array.from({ length: count }, (_, i) => [15, low(i), 115, low(i) + leg] as const);

    // The foot meets each leg along its own stretch, so that the skin closes.
    const foot = Array.from(
        { length: 2 * count - 1 },
        (_, i) => (i % 2 ? [0, low((i - 1) / 2) + leg, 15, low((i + 1) / 2)] : [0, low(i / 2), 15, low(i / 2) + leg]) as [number, number, number, number],
    );

    return prism([[0, 0], ...between, [115, low(count - 1)], [115, top], [0, top]], [...foot, ...legs], depth); // prettier-ignore
}

test('a beam bends and carries as the textbook says', () => {

    const { figures } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -100, 0])] });

    // F L³ / 3 E I with a little shear on top, and 6 F L / b h² at the wall.
    near(figures.deflectionMm, 0.2016, 0.02);
    near(figures.peakMPa, 60, 0.12);
    near(figures.stiffnessNPerMm!, 496, 0.03);
    near(figures.massG, 78.5, 0.001);

    const heavy = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -1, 0])], gravity: at([0, -9.81, 0]) });

    // Its own weight bends it too, but that says nothing about how it gives way to the force.
    near(heavy.figures.stiffnessNPerMm!, 496, 0.03);
    near(figures.safety, 235 / figures.peakMPa, 0.001);
    near(figures.frequenciesHz[0], 815, 0.02);
    assert.deepEqual(figures.applied, { value: 100, unit: 'N' });

    const [{ forceN, momentNm }] = figures.reactions;

    near(forceN.y, 100, 0.001);
    near(momentNm.z, 10, 0.01);
    assert.equal(figures.places[0].name, 'Left face');
    assert.deepEqual(figures.places[0].normal, { x: -1, y: 0, z: 0 });
    assert.ok(figures.peakAt.x < 5);
});

test('a twisted shaft and its hollow twin carry as the textbook says', () => {

    for (const bore of [0, 7]) {

        const middle = bore ? 8.5 : 0;

        const { figures } = run(tube(10, 60, bore), { holds: [hold([middle, 0, 0])], loads: [{ id: 'turn', kind: 'torque', on: [at([middle, 0, 60])], torque: at([0, 0, 100]) }] });

        const shear = (2 * 100e3 * 10) / (Math.PI * (10 ** 4 - bore ** 4));

        near(figures.peakMPa, Math.sqrt(3) * shear, 0.06);
        assert.deepEqual(figures.applied, { value: 100, unit: 'N·m' });
        assert.equal(figures.places[1].name, 'Front face');
    }
});

test('a slender column buckles at the load that Euler found', () => {

    const { figures } = run(block([0, 0, 0], [10, 200, 6]), { holds: [hold([5, 0, 3])], loads: [force([5, 200, 3], [0, -1000, 0])] });

    near(figures.buckling!, (Math.PI ** 2 * 200e3 * ((10 * 6 ** 3) / 12)) / (4 * 200 ** 2) / 1000, 0.02);
});

test('legs beside a narrow slot buckle one by one', () => {

    const { figures } = run(
        fork(3, 2, 4),
        { holds: [hold([0, 4, 2])], loads: [force([120, 1.5, 2], [-10, 0, 0]), { ...force([120, 6.5, 2], [-10, 0, 0]), id: 'other' }] },
        { cells: 12_000 },
    );

    // Glued together by larger cells, the legs would be four times stiffer.
    near(figures.buckling!, (Math.PI ** 2 * 200e3 * ((4 * 3 ** 3) / 12)) / (4 * 100 ** 2) / 10, 0.08);
});

test('many slim legs do not hide the one that buckles first', () => {

    const legs = Array.from({ length: 6 }, (_, i) => ({ ...force([115, i * 5 + 1, 2], [-5, 0, 0]), id: 'leg' + i }));

    const { figures } = run(comb(6, 2, 4), { holds: [hold([0, 13, 2])], loads: legs }, { cells: 14_000 });

    near(figures.buckling!, (Math.PI ** 2 * 200e3 * ((4 * 2 ** 3) / 12)) / (4 * 100 ** 2) / 5, 0.08);
});

test('a leg that leans two ways buckles at the load that Euler found', () => {

    const leg = block([0, 0, 0], [6, 6, 100]);

    // A flat foot on the ground, and the top 60 mm to one side and 40 mm to the other.
    const mesh = { ...leg, vertices: leg.vertices.map(({ x, y, z }) => (z ? { x: x + 0.06, y: y + 0.04, z } : { x, y, z })) };

    const length = Math.hypot(60, 40, 100);

    const { figures } = run(
        mesh,
        { holds: [hold([3, 3, 0])], loads: [force([63, 43, 100], [(-2500 * 60) / length, (-2500 * 40) / length, (-2500 * 100) / length])] },
        { cells: 25_000 },
    );

    near(figures.buckling!, 0.748, 0.04);
    assert.equal(judgeStress({ requiredSafety: 2 }, figures).passed, false);
});

test('a slanted plate rings like a straight one', () => {

    const ring = (degrees: number) => {

        const { turn, mesh } = turned(degrees);

        return run(mesh(block([0, 0, 0], [110, 3, 60])), { holds: [hold(turn([0, 1.5, 30]))], loads: [force(turn([110, 1.5, 30]), turn([0, -5, 0]))] }, { cells: 12_000 }).figures
            .frequenciesHz[0];
    };

    near(ring(35), ring(0), 0.08);
});

test('a slanted sheet folds at the load that Euler found, although each wall is about one cell thick', () => {

    const load = (Math.PI ** 2 * 200e3 * 40 * 2.4 ** 3) / 12 / 4 / 100 ** 2;

    for (const degrees of [30, 45]) {

        const { turn, mesh } = turned(degrees);

        const { figures } = run(
            mesh(block([0, 0, 0], [100, 2.4, 40])),
            { holds: [hold(turn([0, 1.2, 20]))], loads: [force(turn([100, 1.2, 20]), turn([-load, 0, 0]))] },
            { cells: 7000 },
        );

        // The cells alone would be up to 1.4 times too stiff.
        near(figures.buckling!, 1, 0.08);
        near(figures.frequenciesHz[0], 0.5596 * Math.sqrt(200e9 / 7850 / 12) * (0.0024 / 0.1 ** 2), 0.04);
    }
});

test('a plate that lies on two feet bends freely between them', () => {

    const bench = prism(
        [[0, 0], [20, 0], [20, 6], [380, 6], [380, 0], [400, 0], [400, 8], [0, 8]], // prettier-ignore
        [[0, 0, 20, 6], [380, 0, 400, 6], [0, 6, 400, 8]], // prettier-ignore
        50,
    );

    const { figures } = run(bench, {
        holds: [hold([10, 0, 25], 'rests'), { ...hold([390, 0, 25], 'rests'), id: 'other' }],
        loads: [{ id: 'press', kind: 'pressure', on: [at([200, 8, 25])], pressureMPa: 0.001 }],
    });

    // The feet tilt onto their inner edges, 360 mm apart, with 20 mm of the plate behind each.
    const stiff = (200e3 * 50 * 2 ** 3) / 12,
        load = 0.001 * 50;

    near(figures.deflectionMm, (5 * load * 360 ** 4) / (384 * stiff) - (load * 20 ** 2 * 360 ** 2) / (16 * stiff), 0.04);
});

test('a large thin sheet gets no more cells than a block, and its holds bear just what pushes on it', () => {

    const { figures } = run(block([0, 0, 0], [300, 0.3, 200]), { holds: [hold([0, 0.15, 100])], loads: [force([300, 0.15, 100], [0, -0.01, 0])] }, { cells: 4000 });

    assert.ok(figures.check.cells < 8000, figures.check.cells + ' cells');
    assert.deepEqual(figures.reactions[0].forceN, at([0, 0.01, 0]));
    near(figures.reactions[0].momentNm.z, 0.003, 0.001);
    assert.deepEqual(figures.doubts, []);
});
