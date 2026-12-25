import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $$stress } from '@repo/physics';
import { type DesignPreview, gradeFor, gradeOf, judgeStress, type Load, type MeshData, type StressTest, type Vector3 } from '@repo/types';

import { $$stressTest, BusyError } from './index.ts';
import { holdFirmly, suggestStress } from './stress-setup.ts';

type Point = readonly [number, number, number];

const at = ([x, y, z]: Point): Vector3 => ({ x, y, z });

/** A block from one corner to the other, in millimetres. */
function block(a: Point, b: Point): MeshData {

    const vertices = Array.from({ length: 8 }, (_, i) => at([(i & 1 ? b : a)[0] / 1000, (i & 2 ? b : a)[1] / 1000, (i & 4 ? b : a)[2] / 1000]));

    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]; // prettier-ignore

    return { vertices, triangles: quads.flatMap(([p, q, r, s]): MeshData['triangles'] => [[p, q, r], [p, r, s]]) }; // prettier-ignore
}

/** An outline in x and y, stretched along Z. The rectangles [x, y, x, y] fill the outline. */
function prism(outline: (readonly [number, number])[], filled: (readonly [number, number, number, number])[], depth: number): MeshData {

    const vertices: Vector3[] = [],
        triangles: MeshData['triangles'] = [];

    const quad = (...corners: [Point, Point, Point, Point]) => {

        const start = vertices.length;

        vertices.push(...corners.map(([x, y, z]) => at([x / 1000, y / 1000, z / 1000])));
        triangles.push([start, start + 1, start + 2], [start, start + 2, start + 3]);
    };

    outline.forEach(([x, y], i) => {

        const [u, v] = outline[(i + 1) % outline.length];

        quad([x, y, 0], [u, v, 0], [u, v, depth], [x, y, depth]);
    });

    for (const [x, y, u, v] of filled) {

        quad([x, y, 0], [x, v, 0], [u, v, 0], [u, y, 0]);
        quad([x, y, depth], [u, y, depth], [u, v, depth], [x, v, depth]);
    }

    return { vertices, triangles };
}

/** Two legs of 100 mm that stand on a common foot, with a slot between them. */
function fork(leg: number, slot: number, depth: number) {

    const [low, top] = [leg + slot, 2 * leg + slot];

    return prism([[0, 0], [120, 0], [120, leg], [20, leg], [20, low], [120, low], [120, top], [0, top]], [[0, 0, 20, top], [20, 0, 120, leg], [20, low, 120, top]], depth); // prettier-ignore
}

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

/** A block with a thin tab on its side, which starts `low` millimetres above the ground and sticks out by `reach`. */
function tabbed([width, height, depth]: Point, { low, thick, reach }: { low: number; thick: number; reach: number }) {

    const [high, end] = [low + thick, width + reach];

    return prism(
        [[0, 0], [width, 0], [width, low], [end, low], [end, high], [width, high], [width, height], [0, height]], // prettier-ignore
        [[0, 0, width, low], [0, low, width, high], [0, high, width, height], [width, low, end, high]], // prettier-ignore
        depth,
    );
}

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

/** The same part turned about Z by some degrees, and a point or force turned with it. */
function turned(degrees: number) {

    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];

    const turn = ([x, y, z]: Point): Point => [c * x - s * y, s * x + c * y, z];

    return { turn, mesh: ({ vertices, triangles }: MeshData): MeshData => ({ vertices: vertices.map(({ x, y, z }) => at(turn([x, y, z]))), triangles }) };
}

/** A round bar or pipe that stands along Z. */
function tube(radius: number, length: number, bore = 0, sides = 64): MeshData {

    const vertices: Vector3[] = [],
        triangles: MeshData['triangles'] = [];

    for (const r of bore ? [radius, bore] : [radius]) {

        const start = vertices.length;

        const isBore = r === bore && bore > 0;

        for (let i = 0; i < sides; i++) {

            const angle = (i / sides) * 2 * Math.PI;

            for (const z of [0, length]) vertices.push(at([(r * Math.cos(angle)) / 1000, (r * Math.sin(angle)) / 1000, z / 1000]));

            const [p, q, s, t] = [i * 2, i * 2 + 1, ((i + 1) % sides) * 2, ((i + 1) % sides) * 2 + 1].map((v) => v + start);

            triangles.push(...(isBore ? ([[p, q, s], [s, q, t]] as const) : ([[p, s, q], [s, t, q]] as const)).map(([a, b, c]): [number, number, number] => [a, b, c])); // prettier-ignore
        }
    }

    for (let i = 0; i < sides; i++) {

        const j = (i + 1) % sides;

        if (bore) {

            const inner = sides * 2;

            triangles.push([i * 2, inner + i * 2, j * 2], [j * 2, inner + i * 2, inner + j * 2]);
            triangles.push([i * 2 + 1, j * 2 + 1, inner + i * 2 + 1], [j * 2 + 1, inner + j * 2 + 1, inner + i * 2 + 1]);
        } else if (i > 0 && i < sides - 1) {

            triangles.push([0, j * 2, i * 2], [1, i * 2 + 1, j * 2 + 1]);
        }
    }

    return { vertices, triangles };
}

const steel = { ...gradeOf('steel-s235')!, youngGPa: 200, poisson: 0.3 };

const force = (on: Point, value: Point): Load => ({ id: 'push', kind: 'force', on: [at(on)], force: at(value) });

const hold = (on: Point, kind: 'fixed' | 'slides' | 'rests' = 'fixed') => ({ id: 'hold', on: [at(on)], kind });

const near = (value: number, wanted: number, share: number) => assert.ok(Math.abs(value / wanted - 1) < share, `${value} is not within ${share * 100}% of ${wanted}`);

const run = (mesh: MeshData, setup: Pick<StressTest, 'holds' | 'loads' | 'gravity'>, extra = {}) => $$stress.test({ mesh, density: 7850, strength: steel, test: setup, ...extra });

const doubtsIn = ({ doubts }: { doubts: { text: string }[] }) => doubts.map(({ text }) => text).join();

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

test('a deep cut in a thin plate makes it weaker, and a scratch only hides how high the stress gets there', () => {

    const bend = (thick: number, deep: number, cells: number) => {

        const low = thick - deep;

        const plate = prism(
            [[0, 0], [150, 0], [150, thick], [75.5, thick], [75.5, low], [75, low], [75, thick], [0, thick]], // prettier-ignore
            [[0, 0, 75, low], [0, low, 75, thick], [75, 0, 75.5, low], [75.5, 0, 150, low], [75.5, low, 150, thick]], // prettier-ignore
            100,
        );

        return doubtsIn(run(plate, { holds: [hold([0, low / 2, 50])], loads: [force([150, low / 2, 50], [0, -5, 0])] }, { cells }).figures);
    };

    // The plate is two cells thick in the first case and one in the second.
    assert.match(bend(5, 4.4, 6000), /gap of 0\.5 mm is too narrow/);
    assert.match(bend(2, 1.5, 6000), /gap of 0\.5 mm is too narrow/);
    assert.doesNotMatch(bend(5, 0.8, 6000), /gap of/);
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

test('a material gets a grade only when its name says enough', () => {

    const grades = {
        'Steel A572 Grade 50': 'steel-s235',
        'Steel grade 5.8': 'steel-s235',
        'Chromoly 4130': 'steel-s355',
        'Titanium grade 5': 'titanium-5',
        'Grade 2 titanium': 'titanium-2',
        'Aluminium bronze': 'brass',
        'Grey iron': 'cast-iron',
        'Marine plywood': 'plywood',
        'Marine grade stainless': 'stainless-316',
        'Glass filled nylon': 'nylon',
        'ABS plastic': 'abs',
        Hliník: 'aluminium-6061',
        'Hliníková zliatina': 'aluminium-6061',
        'EN AW-6082 T6': 'aluminium-6061',
        'Annealed 4140': 'steel-s355',
        'Carbon steel': 'steel-s235',
        'Carbon fibre laminate': 'carbon',
        // What a part is mostly made of counts, not its colour or what is mixed into it.
        'Steel reinforced concrete': 'concrete',
        Železobetón: 'concrete',
        'Titanium grey PLA': 'pla',
        'Carbon fibre ABS': 'abs',
        'Carbon black rubber': 'rubber',
        'Rubber coated steel': 'steel-s235',
        'Bronze anodised aluminium': 'aluminium-6061',
        'Glass bead blasted aluminium': 'aluminium-6061',
        // Sizes, colours and other numbers that are no grade.
        'Aluminium RAL 5010': 'aluminium-6061',
        'Aluminium sheet 1000 x 2000': 'aluminium-6061',
        'PLA 100% infill': 'pla',
        S235JR: 'steel-s235',
        'AISI 304 steel': 'stainless-304',
        '7075-T73': 'aluminium-6061',
        'Nehrdzavejúca oceľ': 'stainless-304',
        Edelstahlrohr: 'stainless-304',
        Ořech: 'oak',
        '  STEEL\n(painted) ': 'steel-s235',
    };

    for (const [name, id] of Object.entries(grades)) assert.equal(gradeFor(name)?.id, id, name);

    // The last ones name two materials, or a grade of who knows what.
    const unclear = ['Copper', 'PTFE plastic', 'Plastic', 'Steel grey plastic', 'Rubberwood', 'Fibreglass', 'Wood', 'Marine', '', 'Steel and glass', 'S235/S355 steel', 'Grade 5', 'steel '.repeat(10_000)]; // prettier-ignore

    // Weaker than the grade that its name would suggest.
    const weak = ['Aluminium 6063-T5', 'Pure aluminium', 'Čistý hliník', 'Aluminium 1050A', '6061-O', 'Die-cast aluminium', 'Liatina hliníková', 'Aluminium foam', 'Iron-filled PLA', 'Oak veneer MDF', 'Pórobetón']; // prettier-ignore

    // One word that nobody here knows is enough to say nothing.
    weak.push('Aluminium AA6063-T5', '6061 (T4)', 'Litý hliník', 'Aluminium geglüht', '20x20 aluminium', 'Aluminium\nannealed', 'Steel filled epoxy', 'Edelstahl-Optik', 'Foam covered in aluminium', 'Leather, titanium grey', 'PLA, 15 % výplň', 'Titanzink', 'Weicheisen', 'Glass wool', 'Recycled rubber'); // prettier-ignore

    // Only looks like metal, says how weak it is, or is weaker in the usual form.
    weak.push('Plastic painted steel', 'Foam finish aluminium', 'Aluminium 3003 x 2 mm', 'Stainless 430 x 2 mm', 'Aluminium UTS 100 MPa', 'C35 slab', 'Carbon plastic', 'Aluminium square tube 40x40x2', 'Hliníková rúrka', 'Aluminium 5754', 'CuZn10', 'Oak stained wood', 'A53 grade A', 'PLA Matte'); // prettier-ignore

    for (const name of [...unclear, ...weak]) assert.equal(gradeFor(name), undefined, name);
});

test('a brittle part is judged by its pull and its push', () => {

    const glass = gradeOf('glass')!;

    const { figures } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [-1000, 0, 0])] }, { strength: glass });

    assert.equal(figures.peakBy, 'push');
    near(figures.safety, glass.crushMPa! / 10, 0.3);
});

test('a face that only rests lets go where the load lifts it', () => {

    const mesh = block([0, 0, 0], [60, 40, 40]);

    const { figures } = run(mesh, { holds: [hold([30, 0, 20], 'rests')], loads: [{ id: 'push', kind: 'spot', on: [at([50, 40, 20])], force: at([0, -5000, 0]), radiusMm: 6 }] });

    const [{ forceN, touching }] = figures.reactions;

    near(forceN.y, 5000, 0.01);
    assert.ok(touching! > 0.3 && touching! < 0.8, 'touching ' + touching);

    assert.throws(() => run(mesh, { holds: [hold([30, 0, 20], 'rests')], loads: [force([30, 40, 20], [0, 10, 0])] }), /lifts|off/);
});

test('a setup that cannot work is refused with the reason', () => {

    const mesh = block([0, 0, 0], [60, 8, 20]);

    const end = force([60, 4, 10], [0, -50, 0]);

    assert.throws(() => run(mesh, { holds: [hold([-30, 4, 10])], loads: [end] }), /30 mm away from the part.*left face/);
    assert.throws(() => run(mesh, { holds: [hold([0, 4, 10], 'slides')], loads: [end] }), /Nothing stops the part from sliding/);
    assert.throws(() => run(mesh, { holds: [hold([60, 4, 10])], loads: [end] }), /held still/);
    assert.throws(() => run(mesh, { holds: [hold([0, 4, 10])], loads: [] }), /Nothing pushes/);
    assert.throws(() => run({ vertices: [at([0, 0, 0]), at([1, 0, 0]), at([0, 1, 0])], triangles: [[0, 1, 2]] }, { holds: [hold([0, 0, 0])], loads: [end] }), /no volume/);
});

/** The same mesh with every group of triangles on vertices of its own, as the mesher gives the faces of a solid. */
function apart({ vertices, triangles }: MeshData, groupOf: (middle: Vector3) => number): MeshData {

    const found: Vector3[] = [];

    const own = new Map<string, number>();

    const moved = triangles.map((corners) => {

        const middle = at([0, 1, 2].map((k) => corners.reduce((sum, v) => sum + Object.values(vertices[v])[k] / 3, 0)) as [number, number, number]);

        return corners.map((v) => {

            const key = v + ' ' + groupOf(middle);

            if (!own.has(key)) own.set(key, found.push(vertices[v]) - 1);

            return own.get(key)!;
        }) as [number, number, number];
    });

    return { vertices: found, triangles: moved };
}

test('a point a little off the part goes to the face that it must mean', () => {

    const locate = (mesh: MeshData, ...points: Point[]) => $$stress.locate(mesh, points.map(at));

    const bar = block([0, 0, 0], [100, 20, 20]);

    const [on, above, corner, far] = locate(bar, [50, 20, 10], [50, 24, 10], [50, 23, 22.5], [50, 30, 10]);

    assert.deepEqual([on.distanceMm, on.name], [0, 'top face']);
    assert.deepEqual([above.name, above.distanceMm, above.at], ['top face', 4, at([50, 20, 10])]);
    // Beyond an edge, both faces are equally near.
    assert.deepEqual([corner.at, far.at, far.distanceMm], [undefined, undefined, 10]);
    // What is a little beside a large part is far away from a small one.
    assert.equal(locate(block([0, 0, 0], [10, 10, 10]), [5, 13, 5])[0].at, undefined);
    // Inside a thin plate, nobody can tell which side is meant.
    assert.equal(locate(block([0, 0, 0], [80, 4, 80]), [40, 2, 40])[0].at, undefined);

    assert.throws(
        () => run(bar, { holds: [hold([0, 10, 10])], loads: [force([50, 25, 25], [0, -50, 0])] }),
        /away from the part\. The nearest are its .* face at .* and its .* face at /,
    );
});

test('the middle of a hole stands for its wall, also when the hole was drawn in two halves', () => {

    const pipe = tube(20, 8, 3);

    const halves = apart(pipe, ({ x, y, z }) => (z < 0.001 ? 0 : z > 0.007 ? 1 : Math.hypot(x, y) > 0.01 ? 2 : y > 0 ? 3 : 4));

    for (const mesh of [pipe, halves]) {

        assert.deepEqual(
            $$stress
                .faces(mesh)
                .map(({ kind }) => kind)
                .sort(),
            ['flat', 'flat', 'hole', 'round'],
        );

        const [middle, mouth] = $$stress.locate(mesh, [at([0, 0, 4]), at([0, 0, 8])]);

        assert.equal(middle.name, 'hole ø6 mm');
        near(Math.hypot(middle.at!.x, middle.at!.y), 3, 0.01);
        assert.equal(middle.at!.z, 4);
        // The face around it is just as near to a point in its mouth.
        assert.equal(mouth.at, undefined);
    }
});

test('the picture unpacks to the figures', () => {

    const { figures, field } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -100, 0])] });

    const bytes = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)).buffer;

    const position = new Uint16Array(bytes(field.position)),
        stress = new Uint16Array(bytes(field.stress)),
        move = new Int16Array(bytes(field.move)),
        triangles = new Uint16Array(bytes(field.triangles)),
        faces = new Uint16Array(bytes(field.faces));

    assert.equal(position.length, field.points * 3);
    assert.equal(stress.length, field.points);
    assert.equal(move.length, field.points * 3);
    assert.equal(triangles.length, faces.length * 3);
    assert.ok(triangles.every((v) => v < field.points));
    assert.ok(faces.every((face) => face < field.names.length));
    assert.equal(Math.max(...stress), 65535);
    near(field.reachMm, figures.deflectionMm, 0.001);

    // The far end moves down by the whole deflection.
    const end = move.findIndex((value, i) => i % 3 === 1 && value === Math.min(...move));

    near((field.low.x * 65535 + position[end - 1] * field.span.x) / 65535, 100, 0.001);
});

test('more load is judged without a new calculation', () => {

    const { figures } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -100, 0])] });

    const rules = { requiredSafety: 2, maxDeflectionMm: 0.3 };

    const once = judgeStress(rules, figures),
        twice = judgeStress(rules, figures, 2);

    assert.equal(once.passed, true);
    assert.equal(twice.passed, false);
    near(twice.safety, once.safety / 2, 1e-6);
    assert.deepEqual(
        twice.rules.filter(({ passed }) => !passed).map(({ id }) => id),
        ['strength', 'deflection'],
    );
    near(once.reach, 0.3 / figures.deflectionMm, 1e-6);
    assert.equal(once.rough, false);

    // The calculation is made for small movements, so a load that bends the part far takes its word away.
    const bent = judgeStress(rules, figures, 100);

    assert.deepEqual(
        bent.doubts.map(({ kind }) => kind),
        ['moves'],
    );
    assert.match(bent.doubts[0].text, /^The part moves by 20% of its size/);
});

const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

const frame = (x: number, y: number, z: number) => ({ ...still, position: { x, y, z } });

const aluminium = { name: 'Aluminium', density: 2700, friction: 0.4 };

/** A stand, an arm on it and a weight that a motor turns at the end of the arm. */
const crane = {
    revision: crypto.randomUUID(),
    assembly: { id: 'crane', name: 'Crane', groups: [{ id: 'all', name: 'All', components: ['stand', 'arm', 'load'].map((id) => ({ id, name: id, material: 'Aluminium' })) }] },
    parts: [
        { id: 'stand', name: 'Stand', material: aluminium, transform: still, motion: 'fixed', mesh: block([-20, 0, -20], [20, 100, 20]) },
        { id: 'arm', name: 'Arm', material: aluminium, transform: frame(0, 0.1, 0), motion: 'dynamic', mesh: block([-10, 0, -10], [150, 10, 10]) },
        { id: 'load', name: 'Load', material: { ...aluminium, name: 'Mystery' }, transform: frame(0.15, 0.1, 0), motion: 'dynamic', mesh: block([0, 0, -10], [20, 10, 10]) },
    ],
    joints: [
        { id: 'foot', type: 'fixed', partA: 'stand', partB: 'arm', frameA: frame(0, 0.1, 0), frameB: still },
        {
            id: 'tip',
            type: 'revolute',
            partA: 'arm',
            partB: 'load',
            frameA: frame(0.15, 0.005, 0),
            frameB: frame(0, 0.005, 0),
            axis: { x: 1, y: 0, z: 0 },
            motor: { targetVelocity: 1, maxTorque: 0.2 },
        },
    ],
} as unknown as DesignPreview;

async function project(t: TestContext) {

    const root = await mkdtemp(join(tmpdir(), 'stress-'));

    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'crane'));
    await writeFile(join(root, 'crane', 'preview.json'), JSON.stringify(crane));

    return { root, experimentId: 'crane' };
}

test('a first test follows from how the part is joined', async (t) => {

    const target = await project(t);

    const arm = await $$stressTest.suggest(target, 'arm');

    // The grade is left to the material, so that the test follows when that changes.
    assert.equal(arm.grade, undefined);
    assert.equal(arm.needsGrade, false);
    assert.deepEqual(
        arm.holds.map(({ label, kind, on }) => [label, kind, on[0].y]),
        [['Held by Stand', 'fixed', 0]],
    );

    const [weight, motor, push] = arm.loads;

    assert.match(weight.label!, /^Weight of Load, 10.8 g × 3$/);
    assert.ok(weight.kind === 'force' && weight.force.y < 0 && weight.on[0].x === 150);
    near(weight.kind === 'force' ? -weight.force.y : 0, 0.004 * 2.7 * 9.81 * 3, 0.01);
    assert.ok(motor.kind === 'torque' && motor.torque.x === 0.2);
    assert.deepEqual(arm.gravity, { x: 0, y: -9.81, z: 0 });

    // The arm sticks out, so a hand presses its end down. The stand is upright, so it is pushed over.
    assert.deepEqual([push.label, push.kind === 'force' && push.force, push.on], ['Push of a hand', { x: 0, y: -50, z: 0 }, weight.on]);

    const stand = await $$stressTest.suggest(target, 'stand');

    assert.deepEqual([stand.holds[0].label, stand.holds[0].on[0].y], ['Stands here', 0]);
    assert.ok(stand.loads.some((one) => one.label === 'Push of a hand' && one.kind === 'force' && one.force.y === 0 && Math.abs(one.force.x) + Math.abs(one.force.z) === 50));

    const load = await $$stressTest.suggest(target, 'load');

    assert.equal(load.needsGrade, true);
    assert.equal(load.loads[0].label, 'Push of a hand');

    await assert.rejects($$stressTest.suggest(target, 'nothing'), /stand, arm, load/);
});

test('a thin plate on another part is held at its ends, so that it can bend', () => {

    const base = structuredClone(crane);

    base.parts[1].mesh = block([-100, 0, -40], [100, 3, 40]);
    base.joints![0].frameA.position = { x: 0, y: 0.1, z: 0 };
    base.joints![1].frameA.position = { x: 0.04, y: 0.003, z: 0 };

    const { holds, loads } = suggestStress(base, 'arm');

    assert.deepEqual(
        holds.map(({ label, on }) => [label, Math.abs(on[0].x)]),
        [
            ['Held at one end', 100],
            ['Held at the other end', 100],
        ],
    );
    assert.deepEqual(
        loads.map(({ id, label }) => id + ' ' + label),
        ['load-1 Weight of Load, 10.8 g × 3', 'load-2 Motor of Load', 'load-3 Push of a hand'],
    );
    assert.ok(loads[2].kind === 'spot' && loads[2].on[0].y === 3 && loads[2].force.y === -50);
});

test('a body on wheels is held at its wheels, and a small part presses only where it stands', () => {

    const wheel = (id: string, x: number) => ({ id, name: id, material: aluminium, transform: frame(x, 0.02, 0), motion: 'dynamic', mesh: block([-20, -20, 40], [20, 20, 50]) });

    const car = {
        parts: [
            { id: 'body', name: 'Body', material: aluminium, transform: frame(0, 0.03, 0), motion: 'dynamic', mesh: block([-100, 0, -40], [100, 30, 40]) },
            wheel('front', 0.08),
            wheel('rear', -0.08),
            { id: 'box', name: 'Box', material: aluminium, transform: frame(0.05, 0.06, 0), motion: 'dynamic', mesh: block([-10, 0, -10], [10, 20, 10]) },
        ],
        joints: [
            { id: 'a', type: 'revolute', partA: 'body', partB: 'front', frameA: frame(0.08, -0.01, 0.04), frameB: frame(0, 0, 0.04), axis: { x: 0, y: 0, z: 1 } },
            { id: 'b', type: 'revolute', partA: 'body', partB: 'rear', frameA: frame(-0.08, -0.01, 0.04), frameB: frame(0, 0, 0.04), axis: { x: 0, y: 0, z: 1 } },
            { id: 'c', type: 'fixed', partA: 'body', partB: 'box', frameA: frame(0.05, 0.03, 0), frameB: still },
        ],
    } as unknown as DesignPreview;

    const { holds, loads } = suggestStress(car, 'body');

    assert.deepEqual(
        holds.map(({ label }) => label),
        // Both wheels sit on the same side of this body, which is held once.
        ['Held by front and 1 more'],
    );

    const [box] = loads;

    assert.match(box.label ?? '', /^Weight of Box/);
    assert.ok(box.kind === 'spot' && Math.abs(box.radiusMm - 10) < 0.1 && Math.abs(box.on[0].x - 50) < 0.1 && Math.abs(box.on[0].y - 30) < 0.1);

    const front = suggestStress(car, 'front');

    const [ground, ...others] = front.loads;

    // The ground carries half of the car, and the hand of somebody who leans on it.
    assert.deepEqual([front.holds.map(({ label }) => label), ground.label, others], [['Held by Body'], 'Push of the ground', []]);
    assert.ok(ground.kind === 'force' && ground.force.y > 50 && ground.force.y < 80 && ground.on[0].y === -20);

    // Bolted to the ground somewhere else, the wheel carries nothing.
    const parked = { ...car, parts: car.parts.map((part) => (part.id === 'body' ? { ...part, motion: 'fixed' as const } : part)) };

    assert.equal(suggestStress(parked, 'front').loads[0].label, 'Push of a hand');
});

/** Blocks and wheels with their corners in millimetres, joined at points of the model. */
function machineOf(parts: { id: string; mesh: MeshData; density?: number; fixed?: boolean }[], joints: [string, string, Point, Point?][]) {

    return {
        parts: parts.map(({ id, mesh, density = 2700, fixed }) => ({
            id,
            name: id,
            material: { ...aluminium, density },
            transform: still,
            motion: fixed ? 'fixed' : 'dynamic',
            mesh,
        })),
        joints: joints.map(([partA, partB, [x, y, z], axis], i) => {

            const at = frame(x / 1000, y / 1000, z / 1000);

            return { id: 'joint-' + i, partA, partB, frameA: at, frameB: at, ...(axis ? { type: 'revolute', axis: { x: axis[0], y: axis[1], z: axis[2] } } : { type: 'fixed' }) };
        }),
    } as unknown as DesignPreview;
}

const labels = ({ holds, loads }: Pick<StressTest, 'holds' | 'loads'>) => [holds.map(({ label }) => label), loads.map(({ label }) => label)];

const down = (load: Load) => (load.kind === 'force' || load.kind === 'spot' ? -load.force.y : 0);

test('parts in a loop carry only what hangs on them', () => {

    // A crank and a rocker on one base, with a coupler of 27 g between them.
    const linkage = machineOf(
        [
            { id: 'base', mesh: block([0, -20, 0], [200, 0, 20]), fixed: true },
            { id: 'crank', mesh: block([20, 0, 0], [30, 80, 10]) },
            { id: 'rocker', mesh: block([170, 0, 0], [180, 80, 10]) },
            { id: 'coupler', mesh: block([20, 80, 0], [120, 90, 10]) },
        ],
        [['base', 'crank', [25, 0, 5], [0, 0, 1]], ['base', 'rocker', [175, 0, 5], [0, 0, 1]], ['crank', 'coupler', [25, 80, 5], [0, 0, 1]], ['coupler', 'rocker', [175, 80, 5], [0, 0, 1]]], // prettier-ignore
    );

    assert.deepEqual(labels(suggestStress(linkage, 'crank')), [['Held by base'], ['Share of coupler, 13.5 g × 3', 'Push of a hand']]);

    // All three hang on the base once, half on each hinge.
    const { loads } = suggestStress(linkage, 'base');

    near(down(loads[0]) + down(loads[1]), 0.0702 * 9.81 * 3, 0.01);
});

test('of two parts that are bolted down, the heavier one holds the other', () => {

    const lamp = machineOf(
        [
            { id: 'wall', mesh: block([-100, -200, -200], [0, 200, 200]), fixed: true },
            { id: 'bracket', mesh: block([0, -5, -10], [150, 5, 10]), fixed: true },
            { id: 'lamp', mesh: block([130, -35, -10], [150, -5, 10]) },
        ],
        [['wall', 'bracket', [0, 0, 0]], ['bracket', 'lamp', [140, -5, 0]]], // prettier-ignore
    );

    assert.deepEqual(labels(suggestStress(lamp, 'bracket')), [['Held by wall'], ['Weight of lamp, 32.4 g × 3', 'Push of a hand']]);
    assert.deepEqual(labels(suggestStress(lamp, 'wall')), [['Stands here'], ['Push of a hand']]);
});

test('the ground reaches a frame through its wheels, however heavy they are', async () => {

    const wheels = [-1, 1].map((side) => {

        const { vertices, triangles } = tube(30, 20);

        return { id: side < 0 ? 'left' : 'right', mesh: { vertices: vertices.map(({ x, y, z }) => ({ x, y, z: z + side * 0.1 - 0.01 })), triangles }, density: 7850 };
    });

    const cart = machineOf(
        [
            { id: 'box', mesh: block([-40, 10, -30], [40, 30, 30]) },
            { id: 'axle', mesh: block([-5, -5, -90], [5, 10, 90]), density: 900 },
            ...wheels,
            // Something else that is bolted down nearby does not hold the cart.
            { id: 'ramp', mesh: block([300, -30, 0], [400, 0, 100]), fixed: true },
        ],
        [['box', 'axle', [0, 10, 0]], ['axle', 'left', [0, 0, -90], [0, 0, 1]], ['axle', 'right', [0, 0, 90], [0, 0, 1]]], // prettier-ignore
    );

    const axle = suggestStress(cart, 'axle');

    assert.deepEqual(labels(axle), [
        ['Held by left', 'Held by right'],
        ['Weight of box, 259 g × 3', 'Push of a hand'],
    ]);

    const left = suggestStress(cart, 'left');

    assert.deepEqual(labels(left), [['Held by axle'], ['Push of the ground']]);

    // A wheel without a hole is held at its side, because the ground needs the tread.
    assert.ok(Math.abs(left.holds[0].on[0].z + 90) < 0.01);

    // A leg between the frame and its wheel passes the push of the ground on.
    const trike = machineOf(
        [
            { id: 'seat', mesh: block([-60, 100, -60], [60, 120, 60]) },
            ...[-1, 1].flatMap((side) => [
                { id: 'leg ' + side, mesh: block([side * 50 - 5, 0, -5], [side * 50 + 5, 100, 5]) },
                { id: 'foot ' + side, mesh: block([side * 50 - 15, -10, -15], [side * 50 + 15, 0, 15]) },
            ]),
        ],
        [-1, 1].flatMap((side): [string, string, Point][] => [['seat', 'leg ' + side, [side * 50, 100, 0]], ['leg ' + side, 'foot ' + side, [side * 50, 0, 0]]]), // prettier-ignore
    );

    const leg = suggestStress(trike, 'leg 1');

    assert.deepEqual(labels(leg), [['Held by seat'], ['Push of the ground on foot 1']]);
    assert.ok(down(leg.loads[0]) < -50);
});

test('a thin plate is held at two ends that carry nothing else', () => {

    const plate = { id: 'shelf', mesh: block([-100, 0, -40], [100, 3, 40]) };

    const alone = suggestStress(machineOf([plate], []), 'shelf');

    assert.deepEqual(
        alone.holds.map(({ on }) => Math.abs(on[0].x)),
        [100, 100],
    );

    const shelf = machineOf(
        [{ id: 'foot', mesh: block([-60, -40, -30], [60, 0, 30]), fixed: true }, plate, { id: 'hook', mesh: block([100, -10, -5], [110, 3, 5]) }],
        [['foot', 'shelf', [0, 0, 0]], ['shelf', 'hook', [100, 1.5, 0]]], // prettier-ignore
    );

    const { holds, loads } = suggestStress(shelf, 'shelf');

    assert.deepEqual(
        holds.map(({ on }) => Math.abs(on[0].z)),
        [40, 40],
    );
    assert.equal(loads[0].on[0].x, 100);
});

test('legs under one face hold it once, so that something is left to push on', async () => {

    const spots = [-1, 1].flatMap((x) => [-1, 1].map((z) => [x, z] as const));

    const table = (thick: number) =>
        machineOf(
            [
                { id: 'top', mesh: block([-200, 300, -120], [200, 300 + thick, 120]) },
                ...spots.map(([x, z], i) => ({ id: 'leg ' + i, mesh: block([x * 180 - 12, 0, z * 100 - 12], [x * 180 + 12, 300, z * 100 + 12]) })),
            ],
            spots.map(([x, z], i): [string, string, Point] => ['top', 'leg ' + i, [x * 180, 300, z * 100]]),
        );

    const thick = suggestStress(table(60), 'top');

    assert.deepEqual(labels(thick), [['Held by leg 0 and 3 more'], ['Push of a hand']]);
    assert.equal(thick.holds[0].on[0].y, 300);

    // Held all over from below, a thin plate could not bend and would pass every test.
    const thin = suggestStress(table(3), 'top');

    assert.deepEqual(labels(thin), [['Held at one end', 'Held at the other end'], ['Push of a hand']]);
    assert.deepEqual(
        thin.holds.map(({ on }) => Math.abs(on[0].x)),
        [200, 200],
    );
    assert.ok(thin.loads[0].on[0].y === 303 && down(thin.loads[0]) === 50);
});

test('wheels beside a body hold its sides, however close they are to its top', () => {

    const car = machineOf(
        [
            { id: 'body', mesh: block([-140, 22, -48], [140, 48, 48]) },
            ...[-1, 1].flatMap((x) => [-1, 1].map((z) => ({ id: 'wheel ' + x + ' ' + z, mesh: block([x * 100 - 40, 1, z * 72 - 12], [x * 100 + 40, 81, z * 72 + 12]) }))),
        ],
        [-1, 1].flatMap((x) => [-1, 1].map((z): [string, string, Point, Point] => ['body', 'wheel ' + x + ' ' + z, [x * 100, 41, z * 72], [0, 0, 1]])),
    );

    const { holds } = suggestStress(car, 'body');

    assert.deepEqual(
        holds.map(({ label, on }) => [label, on[0].z]),
        [
            ['Held by wheel -1 -1 and 1 more', -48],
            ['Held by wheel -1 1 and 1 more', 48],
        ],
    );
});

test('a wide roller is held at its side, and a part with a single surface is refused', () => {

    for (const width of [20, 60, 100]) {

        const roller = machineOf(
            [
                { id: 'frame', mesh: block([-100, 40, -60], [100, 60, 60]) },
                { id: 'roller', mesh: tube(30, width) },
                { id: 'skid', mesh: block([80, -30, -10], [100, 40, 10]) },
            ],
            [['frame', 'roller', [0, 0, width / 2], [0, 0, 1]], ['frame', 'skid', [90, 40, 0]]], // prettier-ignore
        );

        const { holds, loads } = suggestStress(roller, 'roller');

        assert.deepEqual([holds[0].label, loads[0].label], ['Held by frame', 'Push of the ground']);
        assert.ok(
            [0, width].some((z) => Math.abs(holds[0].on[0].z - z) < 0.01),
            JSON.stringify(holds),
        );
    }

    // The mesher gives a ball one face whose triangles share their points.
    const [rings, sides] = [24, 32];

    const ball: MeshData = {
        vertices: Array.from({ length: (rings + 1) * sides }, (_, i) => {

            const [tilt, turn] = [(Math.floor(i / sides) / rings) * Math.PI, ((i % sides) / sides) * 2 * Math.PI];

            return { x: 0.02 * Math.sin(tilt) * Math.cos(turn), y: 0.02 * Math.cos(tilt), z: 0.02 * Math.sin(tilt) * Math.sin(turn) };
        }),
        triangles: Array.from({ length: rings * sides }, (_, i) => {

            const right = i - (i % sides) + ((i + 1) % sides);

            return [
                [i, right, i + sides],
                [right, right + sides, i + sides],
            ] as MeshData['triangles'];
        }).flat(),
    };

    assert.throws(() => suggestStress(machineOf([{ id: 'ball', mesh: ball }], []), 'ball'), /ball has a single surface/);
});

test('a test follows the material of its part', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const first = (await $$stressTest.run(target, { id: 'everyday', ...setup })).report;

    const printed = structuredClone(crane);

    printed.parts[1].material = { ...aluminium, name: 'PLA', density: 1240 };
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(printed));

    const [{ stale, figures: _figures, fingerprint: _print, testedAt: _at, author: _author, ...saved }] = await $$stressTest.list(target);

    assert.equal(stale, true);

    const { report } = await $$stressTest.run(target, saved);

    assert.deepEqual([first.figures.strength.name, report.figures.strength.name], [gradeOf('aluminium-6061')!.name, gradeOf('pla')!.name]);
    assert.ok(report.figures.deflectionMm > 10 * first.figures.deflectionMm);
});

test('a new test of the agent replaces its oldest one when there is no room, and never one of a person', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const { report } = await $$stressTest.run(target, { id: 'mine', ...setup });

    const { stale: _stale, ...record } = report;

    const tests = [record, ...Array.from({ length: 23 }, (_, i) => ({ ...record, id: 'agent-' + i, author: 'agent' }))];

    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests }));

    await assert.rejects($$stressTest.run(target, { id: 'more', ...setup }), /24 stress tests/);
    await $$stressTest.run(target, { id: 'more', ...setup }, { author: 'agent' });

    const left = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([left.length, left[0], left[1], left.at(-1)], [24, 'mine', 'agent-1', 'more']);

    // Tests of a part that is gone are in nobody's list, so they go first.
    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests: tests.map((one, i) => (i === 5 ? { ...one, partId: 'old-arm' } : one)) }));
    await $$stressTest.run(target, { id: 'more', ...setup });

    const kept = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([kept.length, kept.includes('agent-4'), kept.at(-1)], [24, false, 'more']);

    // The agent tests unfinished models. A part that is missing there for a while costs a person nothing.
    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests: tests.map((one) => (one.id === 'mine' ? { ...one, partId: 'later' } : one)) }));
    await $$stressTest.run(target, { id: 'more', ...setup }, { author: 'agent' });

    const drafted = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([drafted.length, drafted[0], drafted[1]], [24, 'mine', 'agent-1']);
});

test('points that miss the part a little are put on it, and the rest is left to the test', async (t) => {

    const target = await project(t);

    const setup: StressTest = {
        id: 'mine',
        name: 'Mine',
        partId: 'arm',
        requiredSafety: 2,
        holds: [hold([-13, 5, 0])],
        loads: [{ ...force([150, 5, 0], [0, -20, 0]), label: 'Rope' } as Load, { ...force([75, 14, 0], [0, -20, 0]), id: 'hand', label: 'Hand' } as Load],
    };

    const { test: settled, notes } = $$stressTest.settle(setup, crane);

    assert.deepEqual(notes, [
        'Hold 1 points at (-13, 5, 0), 3 mm off the part. It was moved to its left face at (-10, 5, 0).',
        '“Hand” points at (75, 14, 0), 4 mm off the part. It was moved to its top face at (75, 10, 0).',
    ]);
    assert.deepEqual([settled.holds[0].on, settled.loads[0], settled.loads[1].on], [[at([-10, 5, 0])], setup.loads[0], [at([75, 10, 0])]]);
    assert.deepEqual(setup.holds[0].on, [at([-13, 5, 0])]);
    assert.ok((await $$stressTest.run(target, settled)).report.figures.peakMPa > 0);

    const lost = { ...setup, holds: [hold([-40, 5, 0])] };

    assert.deepEqual($$stressTest.settle(lost, crane).test.holds, lost.holds);
    await assert.rejects($$stressTest.run(target, lost), /30 mm away from the part/);
});

test('a part that is free to move gets the support that the app would suggest', async (t) => {

    const target = await project(t);

    const push = force([150, 5, 0], [0, -20, 0]);

    const setup = (holds: StressTest['holds'], loads = [push]): StressTest => ({ id: 'mine', name: 'Mine', partId: 'arm', requiredSafety: 2, holds, loads });

    const refused = (test: StressTest) =>
        $$stressTest.run(target, test).then(
            () => assert.fail('It ran'),
            (error: unknown) => error,
        );

    // The end may slide up and down, and the arm rests on a stand that is not named.
    const sliding = setup([{ ...hold([-10, 5, 0], 'slides'), label: 'Wall' }]);

    const error = await refused(sliding);

    const held = await $$stressTest.hold(target, sliding, error);

    assert.match(held!.note, /^Nothing stops the part from sliding .* with these holds, so “Held by Stand” was added\.$/);
    assert.deepEqual(
        held!.test.holds.map(({ id, kind }) => [id, kind]),
        [
            ['hold', 'slides'],
            ['added-1', 'fixed'],
        ],
    );
    assert.ok((await $$stressTest.run(target, held!.test)).report.figures.peakMPa > 0);

    // The face it slides on is the one that is bolted in the model.
    const known = setup([hold([75, 0, 0], 'slides')], [force([150, 5, 0], [20, 0, 0])]);

    const firm = await $$stressTest.hold(target, known, await refused(known));

    assert.match(firm!.note, /so the hold counts as bolted\.$/);
    assert.deepEqual([firm!.test.holds.length, firm!.test.holds[0].kind], [1, 'fixed']);

    // One bolted hold is enough. The other support of the app may be the one that the test leaves out.
    const both = holdFirmly(
        crane.parts.find(({ id }) => id === 'arm')!,
        known,
        [hold([75, 0, 0]), { ...hold([-10, 5, 0]), label: 'Held by Post' }],
    );

    assert.deepEqual([both!.note, both!.test.holds.map(({ kind }) => kind)], ['the hold counts as bolted.', ['fixed']]);

    // Something pushes on that face. A firmer hold elsewhere would make the arm look stronger than it is, so the refusal stands.
    const loaded = setup([{ ...hold([-10, 5, 0], 'slides'), label: 'Wall' }], [force([75, 0, 0], [0, 20, 0])]);

    assert.equal(await $$stressTest.hold(target, loaded, await refused(loaded)), undefined);
    // So it does for any other reason.
    assert.equal(await $$stressTest.hold(target, sliding, new Error('Out of memory')), undefined);
    assert.equal(await $$stressTest.hold(target, sliding, await refused(setup([hold([-40, 5, 0])]))), undefined);
});

test('tests are saved, reopened, marked as outdated and removed', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const { report, field } = await $$stressTest.run(target, { id: 'everyday', ...setup });

    assert.equal(report.stale, false);
    assert.equal(report.author, 'user');
    assert.ok(report.figures.safety > 2);

    // The same loads with another rule need no new calculation and keep one test.
    const again = await $$stressTest.run(target, { id: 'everyday', ...setup, requiredSafety: 3 }, { author: 'agent' });

    assert.equal(again.field, field);
    assert.deepEqual(
        (await $$stressTest.list(target)).map(({ id, requiredSafety, author, stale }) => [id, requiredSafety, author, stale]),
        // The agent has only repeated it.
        [['everyday', 3, 'user', false]],
    );
    assert.equal((await $$stressTest.open(target, 'everyday')).field, field);

    const painted = structuredClone(crane);

    painted.parts[1].material.color = '#ff0000';
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(painted));
    assert.equal((await $$stressTest.list(target))[0].stale, false);

    // A result from before the calculation changed.
    const path = join(target.root, 'crane', 'stress.json');

    const current = await readFile(path, 'utf8');

    await writeFile(path, current.replace(/"fingerprint":\s*"[^"]+"/, '"fingerprint":"older"'));
    assert.equal((await $$stressTest.list(target))[0].stale, true);
    await writeFile(path, current);

    painted.parts[1].mesh = block([-10, 0, -10], [150, 6, 10]);
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(painted));
    assert.equal((await $$stressTest.list(target))[0].stale, true);
    await assert.rejects($$stressTest.open(target, 'everyday'), /changed since/);

    await $$stressTest.remove(target, 'everyday');
    assert.deepEqual(await $$stressTest.list(target), []);
    assert.deepEqual((await readdir(join(target.root, 'crane'))).sort(), ['preview.json', 'stress.json']);
});

test('two tests saved at once are both kept, and a broken one does not hide the rest', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'stand');

    await Promise.all(['one', 'two'].map((id) => $$stressTest.run(target, { id, ...setup })));

    const path = join(target.root, 'crane', 'stress.json');

    const { tests } = JSON.parse(await readFile(path, 'utf8'));

    assert.deepEqual(tests.map(({ id }: StressTest) => id).sort(), ['one', 'two']);

    await writeFile(path, JSON.stringify({ tests: [{ id: 'old' }, ...tests] }));
    assert.equal((await $$stressTest.list(target)).length, 2);

    // It may come from a newer version of the app, so it stays in the file.
    await $$stressTest.remove(target, 'one');
    assert.deepEqual(
        JSON.parse(await readFile(path, 'utf8')).tests.map(({ id }: StressTest) => id),
        ['two', 'old'],
    );

    for (const content of ['', '{"tests":[', '{}', 'null']) {

        await writeFile(path, content);
        assert.deepEqual(await $$stressTest.list(target), []);
        await $$stressTest.run(target, { id: 'new', ...setup });
        assert.equal((await $$stressTest.list(target)).length, 1);
    }

    // What was in it is not lost.
    assert.ok((await readdir(join(target.root, 'crane'))).some((name) => name.startsWith('stress.json.damaged-')));
});

test('a test can be called off, and a missing grade is asked for', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'load');

    await assert.rejects($$stressTest.run(target, { id: 'load', ...setup }), /Mystery.*Pick a grade/);
    await assert.rejects($$stressTest.run(target, { id: 'load', ...setup, grade: 'pla' }, { signal: AbortSignal.timeout(50) }), { name: 'TimeoutError' });
    assert.deepEqual(await $$stressTest.list(target), []);

    const { report } = await $$stressTest.run(target, { id: 'load', ...setup, grade: 'pla', allowance: 0.5 });

    assert.equal(report.figures.strength.name, gradeOf('pla')!.name);
    near(report.figures.strength.limitMPa, gradeOf('pla')!.limitMPa / 2, 1e-6);
});

test('a full queue of tests still has places for the team', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const controller = new AbortController();

    // Each asks for something else, because equal tests share one answer.
    const run = (index: number, isTeam: boolean) =>
        $$stressTest.run(target, { id: 'test-' + index, ...setup, allowance: 0.5 + index / 1000 }, { signal: controller.signal, isTeam });

    // Two work at most and six wait, so this is more than the others may have.
    const others = Array.from({ length: 9 }, (_, index) => run(index, false));

    await assert.rejects(Promise.race(others), BusyError);

    const team = run(20, true).then(
        () => 'tested',
        (error: Error) => error.message,
    );

    // Whoever asks later is told at once that there is no room. After two of them the team has its place, so nobody has to wait for a whole test.
    for (const index of [21, 22]) await Promise.race([team, run(index, false).catch(() => undefined)]);

    controller.abort(new Error('enough'));
    assert.match(await team, /^(tested|enough)$/);
    await Promise.allSettled(others);
});
