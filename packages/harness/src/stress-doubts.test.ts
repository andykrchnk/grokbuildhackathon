import { test } from 'node:test';
import assert from 'node:assert/strict';

import { judgeStress, type MeshData } from '@repo/types';

import { at, block, doubtsIn, force, fork, hold, near, type Point, prism, run, tube, turned } from './stress-fixture.ts';

/** A strip of sheet metal along X that turns up along Y, with a rounded bend. */
function bracket(thick: number, reach: number, width: number): MeshData {

    const round = 3;

    const bend = Array.from({ length: 9 }, (_, i) => ((270 - i * 11.25) * Math.PI) / 180).map((angle) => [Math.cos(angle), Math.sin(angle)]);

    const middle = thick + round;

    // Pairs of points on both sides of the sheet, from one end to the other.
    const pairs = [
        [[reach, 0], [reach, thick]], // prettier-ignore
        ...bend.map(([c, s]) => [round + thick, round].map((r) => [middle + c * r, middle + s * r])),
        [[0, reach], [thick, reach]], // prettier-ignore
    ];

    const vertices = pairs.flatMap(([[x, y], [u, v]]) => [at([x / 1000, y / 1000, 0]), at([u / 1000, v / 1000, 0]), at([x / 1000, y / 1000, width / 1000]), at([u / 1000, v / 1000, width / 1000])]); // prettier-ignore

    const quads = pairs.slice(1).flatMap((_, i) => {

        const [a, b] = [i * 4, i * 4 + 4];

        return [[a, a + 1, b + 1, b], [a + 2, b + 2, b + 3, a + 3], [a, b, b + 2, a + 2], [a + 1, a + 3, b + 3, b + 1]]; // prettier-ignore
    });

    const last = pairs.length * 4 - 4;

    quads.push([0, 2, 3, 1], [last, last + 1, last + 3, last + 2]);

    return { vertices, triangles: quads.flatMap(([p, q, r, t]): MeshData['triangles'] => [[p, r, q], [p, t, r]]) }; // prettier-ignore
}

/** A block with a thin tab on its side, which starts `low` millimetres above the ground and sticks out by `reach`. */
function tabbed([width, height, depth]: Point, { low, thick, reach }: { low: number; thick: number; reach: number }) {

    const [high, end] = [low + thick, width + reach];

    return prism(
        [[0, 0], [width, 0], [width, low], [end, low], [end, high], [width, high], [width, height], [0, height]], // prettier-ignore
        [[0, 0, width, low], [0, low, width, high], [0, high, width, height], [width, low, end, high]], // prettier-ignore
        depth,
    );
}

test('a slanted slot that the cells bridge counts as solid, and one that they leave open does not', () => {

    const { turn, mesh } = turned(35);

    const press = (slot: number) =>
        run(mesh(fork(5, slot, 8)), { holds: [hold(turn([0, 5 + slot / 2, 4]))], loads: [force(turn([120, slot + 7.5, 4]), turn([0, 10, 0]))] }, { cells: 9000 }).figures;

    const [narrow, wide] = [press(0.5), press(6)];

    assert.match(narrow.doubts.map(({ text }) => text).join(), /gap of 0\.5 mm is too narrow/);
    assert.doesNotMatch(wide.doubts.map(({ text }) => text).join(), /gap/);
    // One leg alone, bent by its own force.
    near(wide.deflectionMm, (10 * 100 ** 3) / (3 * 200e3 * ((8 * 5 ** 3) / 12)), 0.12);
});

test('walls thinner than a cell are in doubt, because they come out too stiff', () => {

    const angle = prism([[0, 0], [1, 0], [1, 59], [100, 59], [100, 60], [0, 60]], [[0, 0, 1, 59], [0, 59, 1, 60], [1, 59, 100, 60]], 80); // prettier-ignore

    const press = (cells: number) => run(angle, { holds: [hold([0, 30, 40])], loads: [force([100, 59.5, 40], [0, -2, 0])] }, { cells }).figures;

    const isThin = ({ doubts }: ReturnType<typeof press>) => doubts.some(({ text }) => text.startsWith('The walls are thinner'));

    const [rough, good] = [press(4000), press(24_000)];

    assert.equal(isThin(rough), true);
    assert.equal(judgeStress({ requiredSafety: 2 }, rough).rough, true);
    assert.equal(isThin(good), false);
});

test('a slot that is too narrow for the cells is never passed over', () => {

    const { figures } = run(fork(5, 0.5, 4), { holds: [hold([0, 5, 2])], loads: [force([120, 2.5, 2], [0, -4, 0])] }, { cells: 8000 });

    assert.match(figures.doubts.map(({ text }) => text).join(), /gap of 0\.5 mm is too narrow/);
    assert.equal(judgeStress({ requiredSafety: 2 }, figures).rough, true);
});

test('a slot hardly wider than a cell is opened, and the end of a finger close to a wall is said', () => {

    const slot = run(fork(5, 1.4, 3), { holds: [hold([0, 5.7, 1.5])], loads: [force([120, 2.5, 1.5], [0, -2, 0])] }, { cells: 5000 }).figures;

    // One leg alone. With both it would bend a sixth of that.
    near(slot.deflectionMm, (2 * 100 ** 3) / (3 * 200e3 * ((3 * 5 ** 3) / 12)), 0.15);

    // The finger grows out of one wall of a frame and ends half a millimetre before the other.
    const blocks = [block([0, 0, 0], [60, 15, 30]), block([0, 14, 0], [20, 40, 30]), block([40.5, 14, 0], [60, 40, 30]), block([19, 30, 14], [40, 32, 16])];

    const frame: MeshData = {
        vertices: blocks.flatMap(({ vertices }) => vertices),
        triangles: blocks.flatMap(({ triangles }, i) => triangles.map(([a, b, c]): [number, number, number] => [a + 8 * i, b + 8 * i, c + 8 * i])),
    };

    const finger = run(
        frame,
        { holds: [hold([30, 0, 15])], loads: [{ id: 'push', kind: 'spot', on: [at([28, 32, 15])], force: at([0, -20, 0]), radiusMm: 1.5 }] },
        { cells: 9000 },
    ).figures;

    assert.match(finger.doubts.map(({ text }) => text).join(), /gap of 0\.5 mm is too narrow/);
});

test('a thin tab on a thick block is in doubt, although the part is thick on average', () => {

    const tab = prism(
        [[0, 0], [30, 0], [30, 14.7], [90, 14.7], [90, 15.3], [30, 15.3], [30, 30], [0, 30]], // prettier-ignore
        [[0, 0, 30, 14.7], [0, 14.7, 30, 15.3], [0, 15.3, 30, 30], [30, 14.7, 90, 15.3]], // prettier-ignore
        12,
    );

    const { figures } = run(tab, { holds: [hold([0, 7, 6])], loads: [force([90, 15, 6], [0, -0.5, 0])] }, { cells: 8000 });

    assert.ok(figures.check.across > 2, figures.check.across + ' cells across');
    assert.ok(figures.doubts.some(({ text }) => text.startsWith('The walls are thinner')));
});

test('a thin tab that bends is in doubt although the block it sits on is stressed more', () => {

    const press = (value: Point, { depth = 6, low = 20, thick = 0.6 } = {}) => {

        const loads = [force([20, 40, depth / 2], [0, -4000 * depth, 0])];

        if (Math.hypot(...value)) loads.push({ ...force([80, low + thick / 2, depth / 2], value), id: 'tab' });

        return run(tabbed([40, 40, depth], { low, thick, reach: 40 }), { holds: [hold([20, 0, depth / 2])], loads }, { cells: 670 * depth }).figures;
    };

    // A tab of 3 mm is only two cells wide.
    for (const depth of [6, 3]) {

        // By hand 200 MPa in the tab, which the cells do not see at all.
        const bent = press([0, -0.3 * depth, 0], { depth });

        assert.match(doubtsIn(bent), /walls are thinner/);
        assert.equal(judgeStress({ requiredSafety: 1.1 }, bent).rough, true);

        // Pushed along itself it folds at 1.05 times this force.
        assert.match(doubtsIn(press([-5.25 * depth, 0, 0], { depth })), /buckle sooner/);
    }

    // Hardly stressed, but by hand it bends 0.12 mm, and the cells say a third of that.
    const light = press([0, -0.015, 0], { low: 20.2, thick: 0.3 });

    assert.match(doubtsIn(light), /walls are thinner/);
    assert.equal(judgeStress({ requiredSafety: 1.5, maxDeflectionMm: 0.06 }, light).rough, true);

    const idle = press([0, 0, 0]);

    assert.doesNotMatch(doubtsIn(idle), /walls|buckle/);
    // The tab rings at 305 Hz. No number is better than one that may be far off.
    assert.deepEqual(idle.frequenciesHz, []);
});

test('a thin sheet at 45 degrees to the cells is in doubt', () => {

    const { turn, mesh } = turned(45);

    const { figures } = run(mesh(block([0, 0, 0], [40, 0.4, 20])), { holds: [hold(turn([0, 0.2, 10]))], loads: [force(turn([40, 0.2, 10]), turn([0, -0.3, 0]))] }, { cells: 2000 });

    // By hand it bends 0.3 mm and rings at 204 Hz. The cells say a fifth of the one and more than twice the other.
    assert.match(doubtsIn(figures), /walls are thinner/);
    assert.equal(judgeStress({ requiredSafety: 2 }, figures).rough, true);
    assert.deepEqual(figures.frequenciesHz, []);
});

test('thin fins that carry nothing raise no doubt', () => {

    // Where the fins stand, from left to right.
    const feet = [20, 40, 60, 80].map((x) => [x, x + 0.8] as const);

    for (const top of [30, 50]) {

        const edges = [0, ...feet.flat(), 100];

        const sink = prism(
            [[0, 0], [100, 0], [100, 10], ...feet.toReversed().flatMap(([x, u]) => [[u, 10], [u, top], [x, top], [x, 10]] as const), [0, 10]], // prettier-ignore
            [...edges.slice(1).map((x, i) => [edges[i], 0, x, 10] as const), ...feet.map(([x, u]) => [x, 10, u, top] as const)],
            20,
        );

        const { figures } = run(sink, { holds: [hold([0, 5, 10])], loads: [force([100, 5, 10], [0, -300, 0])] }, { cells: 4000 });

        near(figures.deflectionMm, 0.3, 0.03);
        near(figures.peakMPa, 90, 0.08);
        assert.doesNotMatch(doubtsIn(figures), /walls|buckle/);
        assert.equal(judgeStress({ requiredSafety: 2 }, figures).rough, false);
    }
});

test('a thick pad at the end of a thin leaf bends further than the cells see', () => {

    const clip = prism(
        [[0, 0], [80, 0], [80, 5], [110, 5], [110, 0], [118, 0], [118, 10], [110, 10], [110, 5.6], [80, 5.6], [80, 12], [0, 12]], // prettier-ignore
        [[0, 0, 80, 5], [0, 5, 80, 5.6], [0, 5.6, 80, 12], [80, 5, 110, 5.6], [110, 0, 118, 5], [110, 5, 118, 5.6], [110, 5.6, 118, 10]], // prettier-ignore
        10,
    );

    const press = (pull: number) =>
        run(clip, { holds: [hold([0, 6, 5])], loads: [force([40, 12, 5], [0, -700, 0]), { ...force([118, 5, 5], [0, pull, 0]), id: 'pad' }] }, { cells: 5000 }).figures;

    const [pulled, idle] = [press(-0.5), press(-0.001)];

    // By hand the leaf lets its pad down by 0.25 mm. The arm is stressed far more than the leaf, so only the deflection tells.
    assert.ok(pulled.deflectionMm - idle.deflectionMm < 0.2);
    assert.match(doubtsIn(pulled), /walls are thinner/);
    assert.deepEqual(idle.doubts, []);
});

test('a bent sheet raises no doubt about its bend', () => {

    const { figures } = run(bracket(1.5, 60, 20), { holds: [hold([0.75, 60, 10])], loads: [force([60, 0.75, 10], [0, -7.5, 0])] }, { cells: 4000 });

    // The leg above the bend carries the same 450 N mm all along.
    near(figures.peakMPa, 450 / ((20 * 1.5 ** 2) / 6), 0.05);
    assert.doesNotMatch(doubtsIn(figures), /walls/);
});

test('a short lip hardly thicker than a cell is in doubt when it may be stressed more than the rest', () => {

    // The arm carries about 120 MPa at its hold.
    const press = (pull: number) =>
        run(
            tabbed([80, 12, 6], { low: 5, thick: 1.6, reach: 6 }),
            { holds: [hold([0, 6, 3])], loads: [force([80, 2, 3], [0, -324, 0]), { ...force([86, 5.8, 3], [0, pull, 0]), id: 'lip' }] },
            { cells: 4000 },
        ).figures;

    // By hand 200 MPa at the root of the lip. The cells see hardly more than half of it.
    const bent = press(85);

    assert.ok(bent.peakMPa < 130);
    assert.match(doubtsIn(bent), /hardly thicker than the cells/);
    assert.equal(judgeStress({ requiredSafety: 1.5 }, bent).rough, true);

    assert.deepEqual(press(10).doubts, []);
});

test('a thick post that folds first does not hide a thin tab that really folds before it', () => {

    const part = prism(
        [[0, 0], [40, 0], [40, 20], [80, 20], [80, 20.35], [40, 20.35], [40, 40], [25, 40], [25, 140], [15, 140], [15, 40], [0, 40]], // prettier-ignore
        [[0, 0, 40, 20], [0, 20, 40, 20.35], [0, 20.35, 40, 40], [40, 20, 80, 20.35], [15, 40, 25, 140]], // prettier-ignore
        6,
    );

    const { figures } = run(
        part,
        { holds: [hold([20, 0, 3])], loads: [force([20, 140, 3], [0, -6000, 0]), { ...force([80, 20.175, 3], [-10, 0, 0]), id: 'tab' }] },
        { cells: 4000 },
    );

    // By hand the tab folds at 0.66 times this load and the post at 1.5 times.
    assert.ok(figures.buckling! > 1);
    assert.match(doubtsIn(figures), /buckle sooner/);
});

test('an arm gets no lowest frequency when a thin lip on it may ring lower', () => {

    const ring = (reach: number) =>
        run(tabbed([110, 12, 12], { low: 5.7, thick: 0.4, reach }), { holds: [hold([0, 3, 6])], loads: [force([110, 3, 6], [0, -100, 0])] }, { cells: 3000 }).figures.frequenciesHz;

    // By hand the arm rings at 809 Hz and the lip at 566, but the cells say 1057 for the lip.
    assert.deepEqual(ring(24), []);

    // A short lip rings far above the arm.
    near(ring(10)[0], 809, 0.03);
});

test('solids that only touch are in doubt, and a solid that is inside out is refused', () => {

    const pair = (second: MeshData): MeshData => {

        const first = block([0, 0, 0], [20, 20, 40]);

        const start = first.vertices.length;

        return {
            vertices: [...first.vertices, ...second.vertices],
            triangles: [...first.triangles, ...second.triangles.map(([a, b, c]): [number, number, number] => [a + start, b + start, c + start])],
        };
    };

    const press = (mesh: MeshData) => run(mesh, { holds: [hold([10, 10, 0])], loads: [force([80, 10, 35], [0, 0, -50])] }, { cells: 4000 }).figures;

    const arm = block([20, 0, 30], [80, 20, 40]);

    assert.match(
        press(pair(arm))
            .doubts.map(({ text }) => text)
            .join(),
        /never fused/,
    );

    assert.throws(() => press(pair({ ...arm, triangles: arm.triangles.map(([a, b, c]) => [a, c, b]) })), /not closed/);

    const angle = prism([[0, 0], [20, 0], [20, 30], [80, 30], [80, 40], [0, 40]], [[0, 0, 20, 30], [0, 30, 20, 40], [20, 30, 80, 40]], 20); // prettier-ignore

    const fused = run(angle, { holds: [hold([10, 0, 10])], loads: [force([80, 35, 10], [0, -50, 0])] }, { cells: 4000 }).figures;

    assert.doesNotMatch(fused.doubts.map(({ text }) => text).join(), /never fused/);
});

test('a solid part gets no warning about gaps or walls, however it is turned', () => {

    for (const degrees of [10, 25, 45]) {

        const { turn, mesh } = turned(degrees);

        const { figures } = run(mesh(block([0, 0, 0], [60, 20, 12])), { holds: [hold(turn([0, 10, 6]))], loads: [force(turn([60, 10, 6]), turn([0, -50, 0]))] }, { cells: 6000 });

        assert.deepEqual(figures.doubts, [], degrees + ' degrees');

        // A square tube. Its skin goes in and out of the cells on both sides of the wall.
        const bent = run(mesh(tube(20, 60, 17, 4)), { holds: [hold(turn([9.25, 9.25, 0]))], loads: [force(turn([9.25, 9.25, 60]), turn([0, -50, 0]))] }, { cells: 5000 });

        assert.doesNotMatch(doubtsIn(bent.figures), /gap|groove|walls/, 'tube at ' + degrees + ' degrees');
    }
});

test('the stress beside a hole that is too small for the cells is in doubt', () => {

    // Pressed evenly from outside, a disc has twice the pressure at the rim of its hole.
    const press = (bore: number) =>
        run(tube(50, 10, bore), { holds: [hold([30, 0, 0], 'slides')], loads: [{ id: 'press', kind: 'pressure', on: [at([50, 0, 5])], pressureMPa: 10 }] }, { cells: 12_000 })
            .figures;

    const [small, wide] = [press(1.5), press(20)];

    assert.deepEqual(
        small.doubts.map(({ kind }) => kind),
        ['small'],
    );
    assert.match(small.doubts[0].text, /^Hole Ø3 mm is too small/);
    assert.deepEqual(wide.doubts, []);
    near(wide.peakMPa, (2 * 10 * 50 ** 2) / (50 ** 2 - 20 ** 2), 0.08);
    // It lies free on its face, so it has no lowest frequency.
    assert.deepEqual(wide.frequenciesHz, []);
});
