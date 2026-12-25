import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { CompiledDesign, Metrics, Objectives, Quaternion, SimulationResult, TestPlan, Vector3 } from '@repo/types';

import { $$evaluation, $$metrics } from './index.ts';

const origin = { x: 0, y: 0, z: 0 };

const upright = { ...origin, w: 1 };

/** The two frozen checks the planner writes for an exact value. */
function exactly(metric: string, target: number, unit: string): Objectives {

    return [
        { id: 'least', metric, operator: 'atLeast', target, unit },
        { id: 'most', metric, operator: 'atMost', target, unit },
    ];
}

/** A run in which a part stands still in this rotation. */
function leaning(rotation: Quaternion): SimulationResult {

    return {
        config: { timeStep: 0.1, steps: 1, trackPartId: 'plate' },
        frames: [0, 1].map((step) => ({ step, measurements: [], transforms: { plate: { position: origin, rotation } } })),
    };
}

/** A run with these measurements and no tracked part. */
function measured(...measurements: Metrics): SimulationResult {

    return { config: { timeStep: 0.1, steps: 1 }, frames: [0, 1].map((step) => ({ step, measurements, transforms: {} })) };
}

function around(axis: 'x' | 'y' | 'z', degrees: number): Quaternion {

    const half = (degrees * Math.PI) / 360;

    return { ...origin, [axis]: Math.sin(half), w: Math.cos(half) };
}

/** What the solver returns: single precision. */
function single({ x, y, z, w }: Quaternion): Quaternion {

    return { x: Math.fround(x), y: Math.fround(y), z: Math.fround(z), w: Math.fround(w) };
}

function failed(result: SimulationResult, objectives: Objectives) {

    const evaluation = $$evaluation.evaluate(result, objectives);

    return evaluation.passed ? [] : evaluation.failures.map((failure) => failure.objectiveId);
}

function block(id: string, size: Vector3, position: Vector3, rotation: Quaternion): CompiledDesign['parts'][number] {

    const vertices = [-0.5, 0.5].flatMap((x) => [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z) => ({ x: x * size.x, y: y * size.y, z: z * size.z }))));

    return {
        id,
        name: id,
        material: { name: 'Steel', density: 7850, friction: 0.3 },
        mesh: { vertices, triangles: [[0, 1, 2]] },
        colliders: [{ type: 'box', size }],
        transform: { position, rotation },
        motion: 'dynamic',
    };
}

/** The sizes of a block that stands at a place, in millimetres. */
function sizes(size: Vector3, position: Vector3, rotation = upright): SimulationResult {

    const part = block('plate', size, position, rotation);

    const design: CompiledDesign = { assembly: { name: 'Block', groups: [] }, parts: [part], joints: [] };

    const result = { ...leaning(rotation), frames: [0, 1].map((step) => ({ step, measurements: [], transforms: { plate: part.transform } })) };

    const plan: TestPlan = {
        seconds: 0.1,
        part: 'plate',
        axis: 'z',
        driver: null,
        checks: (['width', 'height', 'depth'] as const).map((metric) => ({ metric, operator: 'atLeast', target: 0 })),
        unsupported: [],
    };

    return measured(...$$metrics.measure(design, result, plan));
}

test('an exact angle passes when only rounding keeps the measurement off it', () => {

    // The first two are the rotations a real run failed with, at 14.999999999999996° and 14.99999974°.
    const plates = {
        'every digit': { x: -0.13052619222005157, y: 0, z: 0, w: 0.9914448613738104 },
        'eight decimals': { x: -0.13052619, y: 0, z: 0, w: 0.99144486 },
        'six decimals': { x: -0.130526, y: 0, z: 0, w: 0.991445 },
        'the solver': single(around('x', 15)),
    };

    for (const [name, rotation] of Object.entries(plates)) assert.deepEqual(failed(leaning(rotation), exactly('maximumTilt', 15, 'deg')), [], name);

    for (let degrees = 0; degrees <= 180; degrees++)
        for (const axis of ['x', 'z'] as const)
            assert.deepEqual(failed(leaning(single(around(axis, degrees))), exactly('maximumTilt', degrees, 'deg')), [], degrees + '° about ' + axis);
});

test('a part that hangs upside down measures 180° in single precision', () => {

    // Turned about the vertical as well, so that x² + z² does not add up to exactly 1.
    for (let turn = 0; turn < 360; turn += 7) {

        const half = (turn * Math.PI) / 360;

        assert.deepEqual(failed(leaning(single({ x: Math.cos(half), y: 0, z: Math.sin(half), w: 0 })), exactly('maximumTilt', 180, 'deg')), [], turn + '°');
    }
});

test('an exact size passes wherever the part stands', () => {

    const size = { x: 0.08, y: 0.09, z: 0.005 };

    for (let i = 0; i < 200; i++) {

        const result = sizes(size, { x: i * 0.0137, y: i * 0.0213, z: i * 0.0001 });

        assert.deepEqual(
            [...failed(result, exactly('width', 80, 'mm')), ...failed(result, exactly('height', 90, 'mm')), ...failed(result, exactly('depth', 5, 'mm'))],
            [],
            String(i),
        );
    }

    // Laid flat with a rotation written with six decimals.
    const flat = sizes(size, origin, { x: 0.707107, y: 0, z: 0, w: 0.707107 });

    assert.deepEqual([...failed(flat, exactly('height', 5, 'mm')), ...failed(flat, exactly('depth', 90, 'mm'))], []);
});

test('a peak at its own limit passes when the last digit is rounded up', () => {

    const limit = { id: 'torque', metric: 'motorTorque', operator: 'atMost', target: 6, unit: 'N·m' } as const;

    assert.deepEqual(failed(measured({ metric: 'motorTorque', value: 6.000000000000001, unit: 'N·m' }), [limit]), []);
    assert.deepEqual(failed(measured({ metric: 'motorTorque', value: 6.001, unit: 'N·m' }), [limit]), ['torque']);
});

test('an exact value fails on the side that is really missed', () => {

    for (const [degrees, side] of [
        [0, 'least'],
        [14.5, 'least'],
        [14.999, 'least'],
        [15.001, 'most'],
        [15.5, 'most'],
    ] as const)
        assert.deepEqual(failed(leaning(around('x', degrees)), exactly('maximumTilt', 15, 'deg')), [side], degrees + '°');

    assert.deepEqual(failed(sizes({ x: 0.08, y: 0.08999, z: 0.005 }, origin), exactly('height', 90, 'mm')), ['least']);
    assert.deepEqual(failed(sizes({ x: 0.08, y: 0.090001, z: 0.005 }, origin), exactly('height', 90, 'mm')), ['most']);

    for (const [count, side] of [
        [1, 'least'],
        [3, 'most'],
    ] as const)
        assert.deepEqual(failed(measured({ metric: 'partCount', value: count, unit: 'parts' }), exactly('partCount', 2, 'parts')), [side]);

    // Nothing is forgiven where there is no rounding: a resting part moves by exactly 0.
    assert.deepEqual(failed(measured({ metric: 'travel', value: 1e-9, unit: 'm' }), exactly('travel', 0, 'm')), ['most']);
});

test('the reason of a close miss shows the difference', () => {

    const evaluation = $$evaluation.evaluate(measured({ metric: 'height', value: 90.0004, unit: 'mm' }), exactly('height', 90, 'mm'));

    assert.equal(evaluation.passed, false);

    if (evaluation.passed) return;

    assert.equal(evaluation.failures[0].reason, 'height measured 90.0004 mm, required ≤ 90 mm');
    assert.equal(evaluation.failures[0].measured, 90.0004);
    assert.equal(evaluation.failures[0].expected, 90);
});

test('a value that cannot be measured never passes an exact check', () => {

    const invalid = {
        'no such measurement': measured(),
        'another unit': measured({ metric: 'maximumTilt', value: 15, unit: 'rad' }),
        'not a number': leaning({ x: NaN, y: 0, z: 0, w: 1 }),
        infinite: measured({ metric: 'maximumTilt', value: Infinity, unit: 'deg' }),
    };

    for (const [name, result] of Object.entries(invalid)) {

        const evaluation = $$evaluation.evaluate(result, exactly('maximumTilt', 15, 'deg'));

        assert.equal(evaluation.passed, false, name);

        if (evaluation.passed) continue;

        assert.deepEqual(
            evaluation.failures.map(({ measured, reason }) => [measured, reason]),
            Array(2).fill([null, 'Missing measurement: maximumTilt (deg)']),
            name,
        );
    }
});

test('a swing of exactly the requested range counts as a cycle', () => {

    // The crank turns three times. The rocker swings 70° and back in each turn, in single precision.
    const steps = 36;

    const crank = block('crank', { x: 0.02, y: 0.01, z: 0.01 }, origin, upright);

    const design: CompiledDesign = {
        assembly: { name: 'Rocker', groups: [] },
        parts: [crank, block('rocker', { x: 0.1, y: 0.01, z: 0.01 }, origin, upright)],
        joints: [
            {
                id: 'motor',
                type: 'revolute',
                partA: 'rocker',
                partB: 'crank',
                frameA: { position: origin, rotation: upright },
                frameB: { position: origin, rotation: upright },
                axis: { x: 0, y: 0, z: 1 },
                motor: { targetVelocity: 6, maxTorque: 1 },
            },
        ],
    };

    function cycles(range: number) {

        const frames = Array.from({ length: steps + 1 }, (_, step) => {

            const turned = (step * 1080) / steps;

            const swing = (range / 2) * (1 - Math.cos((turned * Math.PI) / 180));

            return {
                step,
                measurements: [],
                transforms: {
                    crank: { position: origin, rotation: around('z', turned + 1e-3) },
                    rocker: { position: origin, rotation: single(around('z', swing)) },
                },
            };
        });

        frames[0].transforms.crank.rotation = upright;

        const plan: TestPlan = {
            seconds: 3,
            part: 'rocker',
            axis: 'z',
            driver: 'crank',
            checks: [
                { metric: 'sweep', operator: 'atLeast', target: 70 },
                { metric: 'cycles', operator: 'atLeast', target: 3 },
            ],
            unsupported: [],
        };

        const metrics = $$metrics.measure(design, { config: { timeStep: 1 / 12, steps }, frames }, plan);

        return metrics.find(({ metric }) => metric === 'cycles')?.value;
    }

    assert.equal(cycles(69.99999), 3);
    assert.equal(cycles(69.99), 0);
});

test('a frozen plan refuses a driver that no motor turns about its axis', () => {

    const frame = { position: origin, rotation: upright };

    const hinge = { id: 'motor', type: 'revolute' as const, partA: 'rocker', partB: 'crank', frameA: frame, frameB: frame, axis: { x: 0, y: 0, z: 1 } };

    const crank = block('crank', { x: 0.02, y: 0.01, z: 0.01 }, origin, upright);

    const rocker = block('rocker', { x: 0.1, y: 0.01, z: 0.01 }, origin, upright);

    const motor = { targetVelocity: 6, maxTorque: 1 };

    const design = (parts: CompiledDesign['parts'], joints: CompiledDesign['joints']): CompiledDesign => ({ assembly: { name: 'Rocker', groups: [] }, parts, joints });

    const driven = design([crank, rocker], [{ ...hinge, motor }]);

    const plan: TestPlan = { seconds: 1, part: 'rocker', axis: 'z', driver: 'crank', checks: [{ metric: 'width', operator: 'atLeast', target: 1 }], unsupported: [] };

    const run: SimulationResult = {
        config: { timeStep: 0.1, steps: 1 },
        frames: [0, 1].map((step) => ({ step, measurements: [], transforms: { crank: frame, rocker: frame } })),
    };

    assert.equal($$metrics.isDriven(driven, 'crank', 'z'), true);
    assert.equal($$metrics.measure(driven, run, plan).find(({ metric }) => metric === 'turns')?.value, 0);

    for (const [name, other, axis] of [
        ['another axis', driven, 'x'],
        ['no motor', design([crank, rocker], [hinge]), 'z'],
        ['a fixed driver', design([{ ...crank, motion: 'fixed' }, rocker], [{ ...hinge, motor }]), 'z'],
        ['no driver', design([rocker], []), 'z'],
    ] as const) {

        assert.equal($$metrics.isDriven(other, 'crank', axis), false, name);
        assert.throws(() => $$metrics.measure(other, run, { ...plan, axis }), { message: 'Use a dynamic motor-driven crank about ' + axis }, name);
    }
});
