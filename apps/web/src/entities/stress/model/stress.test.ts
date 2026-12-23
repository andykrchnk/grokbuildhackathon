import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import type { StressField, StressReport, StressRun, StressTest } from '@repo/types';

import { marksOf, sameCalculation } from './marks.ts';
import { colorAt, ramp, rampGradient, rampPixels } from './ramp.ts';
import { fitsBox, pickExaggeration, samePicture, unpackField } from './shape.ts';
import { isOutdated, useStress } from './stress.ts';
import { formatNumber, fromField, measure, readNumber, show, toField } from './units.ts';
import { readStress, showApplied, showOverload, showShare } from './verdict.ts';

const setup: StressTest = {
    id: 'shelf',
    name: 'Shelf',
    partId: 'arm',
    requiredSafety: 2,
    holds: [{ id: 'hold-1', label: 'Held by Stand', on: [{ x: 0, y: 5, z: 5 }], kind: 'fixed' }],
    loads: [{ id: 'load-1', kind: 'force', on: [{ x: 100, y: 5, z: 5 }], force: { x: 0, y: -100, z: 0 } }],
};

const figures: StressReport['figures'] = {
    strength: { name: 'Steel S235', youngGPa: 205, poisson: 0.29, limitMPa: 235 },
    peakMPa: 58.75,
    peakBy: 'distortion',
    peakAt: { x: 0, y: 10, z: 5 },
    peakOn: 'Top face, next to “Held by Stand”',
    safety: 4,
    deflectionMm: 0.2,
    deflectionAt: { x: 100, y: 5, z: 5 },
    applied: { value: 100, unit: 'N' },
    stiffnessNPerMm: 500,
    frequenciesHz: [815],
    massG: 78.5,
    volumeMm3: 10000,
    sizeMm: 101,
    places: [
        { id: 'hold-1', name: 'Left face', at: { x: 0, y: 5, z: 5 }, normal: { x: -1, y: 0, z: 0 }, faces: [4] },
        { id: 'load-1', name: 'Right face', at: { x: 100, y: 5, z: 5 }, normal: { x: 1, y: 0, z: 0 }, faces: [5] },
    ],
    reactions: [{ hold: 'hold-1', forceN: { x: 0, y: 100, z: 0 }, momentNm: { x: 0, y: 0, z: 10 } }],
    use: [0.5, 0.3, 0.2, 0, 0, 0, 0, 0, 0, 0],
    check: { cells: 1000, cellMm: 1, across: 8, change: 0.01, ms: 1000 },
    doubts: [],
};

const pack = (values: ArrayBufferView) => Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString('base64');

const field: StressField = {
    points: 3,
    position: pack(Uint16Array.of(0, 0, 0, 65535, 0, 0, 0, 65535, 65535)),
    low: { x: 0, y: -5, z: 0 },
    span: { x: 100, y: 10, z: 20 },
    triangles: pack(Uint16Array.of(0, 1, 2)),
    faces: pack(Uint16Array.of(1)),
    names: ['Left face', 'Top face'],
    stress: pack(Uint16Array.of(0, 65535, 32768)),
    peakMPa: 60,
    move: pack(Int16Array.of(0, 0, 0, 0, -32767, 0, 32767, 0, 0)),
    reachMm: 0.2,
};

const run: StressRun = { report: { ...setup, figures, fingerprint: 'a', testedAt: '2026-12-22T10:00:00.000Z', author: 'user', stale: false }, field };

const start = useStress.getState();

beforeEach(() => useStress.setState(start, true));

test('the picture unpacks to metres, MPa and millimetres', () => {

    const shape = unpackField(field);

    const close = (values: ArrayLike<number>, wanted: number[]) =>
        Array.from(values).forEach((value, i) => assert.ok(Math.abs(value - wanted[i]) < 1e-3 * Math.max(1, Math.abs(wanted[i])), value + ' is not ' + wanted[i]));

    close(shape.position, [0, -0.005, 0, 0.1, -0.005, 0, 0, 0.005, 0.02]);
    close(shape.stress, [0, 60, 30]);
    close(shape.deflection, [0, 0.2, 0.2]);
    assert.ok(Math.abs(shape.move[4] + 0.0002) < 1e-9);
    assert.deepEqual([...shape.triangles, ...shape.faces], [0, 1, 2, 1]);
});

test('a picture is drawn anew when anything on it changes, and only on the part that was tested', () => {

    assert.ok(samePicture(field, { ...field, names: [] }));
    // Twice the load packs into the same strings, and so does a part that has moved or grown.
    assert.ok(!samePicture(field, { ...field, peakMPa: 120, reachMm: 0.4 }));
    assert.ok(!samePicture(field, { ...field, reachMm: 0.3 }));
    assert.ok(!samePicture(field, { ...field, low: { x: 0, y: -8, z: 0 } }));
    assert.ok(!samePicture(field, { ...field, span: { x: 200, y: 20, z: 40 } }));

    const box = { min: { x: 0, y: -0.005, z: 0 }, max: { x: 0.1, y: 0.005, z: 0.02 } };

    assert.ok(fitsBox(field, box));
    assert.ok(!fitsBox(field, { ...box, max: { ...box.max, x: 0.16 } }));
    assert.ok(!fitsBox(field, { min: { ...box.min, y: -0.004 }, max: { ...box.max, y: 0.006 } }));
});

test('bending is exaggerated by a round number until it shows', () => {

    const size = { x: 100, y: 0, z: 0 };

    assert.equal(pickExaggeration(0.2, size), 20);
    assert.equal(pickExaggeration(0.001, size), 5000);
    assert.equal(pickExaggeration(12, size), 1);
    assert.equal(pickExaggeration(0, size), 1);
});

test('the legend and the texture use the same colours', () => {

    assert.deepEqual(colorAt(-1), [0x3a, 0x55, 0xc9]);
    assert.deepEqual(colorAt(2), [0xd6, 0x2f, 0x27]);

    const pixels = rampPixels();

    for (const [at] of ramp) assert.deepEqual([...pixels.slice(Math.round(at * 255) * 4, Math.round(at * 255) * 4 + 3)], colorAt(Math.round(at * 255) / 255));
    assert.match(rampGradient(), /^linear-gradient\(to right, #3a55c9 0%, .*#d62f27 100%\)$/);
});

test('numbers keep three digits and never turn into an exponent', () => {

    assert.deepEqual(
        [0, 0.0123456, 1.5, 58.75, 1234.5, 123456, -0.5, 1e-7, Infinity].map((value) => formatNumber(value)),
        ['0', '0.0123', '1.5', '58.8', '1230', '123\u2009000', '−0.5', '< 0.0001', '∞'],
    );
});

test('units convert there and back', () => {

    assert.equal(show('force', 100, 'newtons'), '100 N');
    assert.equal(show('force', 98.0665, 'kilograms'), '10 kg');
    assert.equal(show('stress', 235, 'imperial'), '34.1 ksi');
    assert.equal(show('length', 25.4, 'imperial'), '1 in');
    assert.equal(show('torque', 1.35582, 'imperial'), '1 lbf·ft');
    assert.deepEqual(measure('mass', 1500, 'newtons'), { value: '1.5', unit: 'kg' });

    for (const system of ['newtons', 'kilograms', 'imperial'] as const) assert.ok(Math.abs(fromField('torque', toField('torque', 12, system), system) - 12) < 0.01);
});

test('the verdict says what the numbers mean and never calls a rough answer a pass', () => {

    const tested = { requiredSafety: 2, figures };

    assert.deepEqual([readStress(tested).outcome, readStress(tested).sentence], ['pass', 'It takes 4 times this load before it bends for good.']);
    assert.equal(readStress(tested, 3).sentence, 'It holds, but with less reserve than the 2× you asked for.');
    assert.equal(readStress(tested, 8).sentence, 'Too weak: Steel S235 bends for good at 50% of this load.');
    assert.equal(readStress({ ...tested, maxDeflectionMm: 0.1 }).sentence, 'Strong enough, but it bends 0.2 mm where 0.1 mm is allowed.');
    assert.equal(readStress({ ...tested, figures: { ...figures, buckling: 1.5 } }).sentence, 'It would suddenly buckle at 1.5 times this load.');
    assert.equal(readStress({ ...tested, figures: { ...figures, buckling: 3 } }).sentence, 'It takes 3 times this load before it buckles.');
    // A thin rod hardly feels the load and still buckles soon.
    assert.equal(readStress({ ...tested, figures: { ...figures, safety: 150, buckling: 2.5 } }).sentence, 'It takes 2.5 times this load before it buckles.');
    assert.equal(readStress({ ...tested, figures: { ...figures, safety: 150 } }).sentence, 'It barely notices this load.');

    const rough = { ...figures, doubts: [{ kind: 'corner' as const, text: 'Sharp corner' }] };

    assert.equal(readStress({ ...tested, figures: rough }).outcome, 'rough');
    assert.equal(readStress({ ...tested, figures: rough }, 5).outcome, 'fail');
    // With ten times the load in reserve the corner cannot change the verdict. A part that lifts off still can.
    assert.equal(readStress({ ...tested, figures: rough }, 0.4).outcome, 'pass');
    assert.equal(readStress({ ...tested, figures: { ...figures, doubts: [{ kind: 'lifts', text: 'Lifts off' }] } }, 0.4).outcome, 'rough');
    // Pushed hard enough to move by a tenth of its size, the part is beyond what the calculation knows.
    assert.deepEqual(readStress(tested).doubts, []);
    assert.match(readStress({ ...tested, figures: { ...figures, safety: 1e6 } }, 60).doubts[0].text, /^The part moves by 12% of its size/);
    assert.equal(showApplied(figures, 2, 'newtons'), '200 N');
    assert.equal(showApplied({ ...figures, applied: undefined }, 2, 'newtons'), '2× its weight');
    assert.equal(showApplied(figures, Infinity, 'newtons'), 'No limit');
});

test('beyond the strength every percent counts, and a part that gives way never reads as 100%', () => {

    assert.deepEqual([0.0004, 0.0114, 0.5, 0.996, 1].map(showShare), ['< 0.1%', '1.1%', '50%', '100%', '100%']);
    assert.deepEqual([1.0001, 1.145, 1.57, 4.94, 23.456].map(showShare), ['101%', '115%', '157%', '494%', '2350%']);
    assert.deepEqual([1.0001, 1.145, 1.57, 20].map(showOverload), ['1.01', '1.15', '1.57', '20']);
});

test('marks stand on the calculated face until they are moved', () => {

    const [hold, load] = marksOf(setup, run, 'newtons', 2);

    assert.deepEqual([hold.label, hold.normal], ['Held by Stand', { x: -1, y: 0, z: 0 }]);
    assert.deepEqual([load.label, load.size, load.push], ['Force', '200 N', { x: 0, y: -100, z: 0 }]);

    const moved = { ...setup, holds: [{ ...setup.holds[0], on: [{ x: 1, y: 5, z: 5 }] }] };

    assert.equal(marksOf(moved, run, 'newtons')[0].normal, undefined);
});

test('only a change that needs a new calculation makes the answer outdated', () => {

    const { show: open, change, changeMark } = useStress.getState();

    open(setup, run);
    assert.equal(isOutdated(useStress.getState()), false);

    change({ name: 'Books', requiredSafety: 3 });
    changeMark('load-1', { label: 'Books' });
    assert.equal(isOutdated(useStress.getState()), false);

    changeMark('load-1', { force: { x: 0, y: -120, z: 0 } });
    assert.equal(isOutdated(useStress.getState()), true);
    assert.equal(sameCalculation(setup, { ...setup, holds: [{ kind: 'fixed', on: [{ z: 5, y: 5, x: 0 }], id: 'hold-1' }] }), true);

    open(setup, { ...run, report: { ...run.report, stale: true } });
    assert.equal(isOutdated(useStress.getState()), true);
});

test('a click places a new mark or moves an old one', () => {

    const { show: open, set, place } = useStress.getState();

    open(setup);
    place({ x: 1, y: 2, z: 3 }, { x: 0, y: 1, z: 0 });
    assert.equal(useStress.getState().draft, setup);

    set({ placing: { type: 'load' } });
    place({ x: 50.12345, y: 10, z: 5 }, { x: 0, y: 1, z: 0 });

    const added = useStress.getState();

    assert.deepEqual(added.draft!.loads[1], { id: 'load-2', on: [{ x: 50.123, y: 10, z: 5 }], kind: 'force', force: { x: 0, y: -50, z: 0 } });
    assert.deepEqual([added.placing, added.picked], [null, 'load-2']);

    set({ placing: { type: 'hold', id: 'hold-1' } });
    place({ x: 100, y: 5, z: 5 }, { x: 1, y: 0, z: 0 });
    assert.deepEqual(useStress.getState().draft!.holds, [{ id: 'hold-1', label: undefined, on: [{ x: 100, y: 5, z: 5 }], kind: 'fixed' }]);

    useStress.getState().removeMark('load-1');
    set({ placing: { type: 'load' } });
    place({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    assert.deepEqual(
        useStress.getState().draft!.loads.map(({ id }) => id),
        ['load-2', 'load-3'],
    );
});

test('typed numbers mean what they look like', () => {

    const read = ['2.5', '2,5', '0,125', '1,000', '12,500.5', '1 000', '1000', '−3', ''].map(readNumber);

    assert.deepEqual(read, [2.5, 2.5, 0.125, 1000, 12500.5, 1000, 1000, -3, undefined]);
    assert.ok(Number.isNaN(readNumber('1,2,3')));
    assert.ok(Number.isNaN(readNumber('ten')));
});
