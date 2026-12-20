import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EvaluationResultZod, type SimulationResult } from '@repo/types';
import { $$evaluation } from '@repo/evaluation';

const identity = { x: 0, y: 0, z: 0, w: 1 };

function frames(steps: number, x: number) {

    return Array.from({ length: steps + 1 }, (_, step) => ({
        step,
        measurements: [],
        transforms: { chassis: { position: { x: step === steps ? x : 0, y: 0, z: 0 }, rotation: identity } },
    }));
}

test('failed checks record expected, measured, time and involved parts', () => {

    const result: SimulationResult = {
        config: { timeStep: 0.5, steps: 2, trackPartId: 'chassis' },
        frames: frames(2, 1.2),
        phases: [{ id: 'phase-0', startStep: 0, endStep: 2 }],
        contactPairs: Array.from({ length: 60 }, (_, i) => ['chassis', 'ramp' + i]),
    };

    const evaluation = $$evaluation.evaluate(result, [{ id: 'distance', metric: 'forwardDistance', operator: 'atLeast', target: 5, unit: 'm' }]);

    assert.equal(evaluation.passed, false);

    if (evaluation.passed) return;

    const [failure] = evaluation.failures;

    assert.equal(failure.objectiveId, 'distance');
    assert.equal(failure.expected, 5);
    assert.equal(failure.measured, 1.2);
    assert.equal(failure.unit, 'm');
    assert.equal(failure.time, 1);
    assert.equal(failure.step, 2);
    assert.equal(failure.phase, 'phase-0');
    assert.deepEqual(failure.parts, ['chassis']);
    assert.ok(failure.events?.some((event) => event.includes('phase-0')));
    assert.deepEqual(EvaluationResultZod.parse(JSON.parse(JSON.stringify(evaluation))), evaluation);
});

test('missing measurements stay failures and never become a pass', () => {

    const result = { config: { timeStep: 1, steps: 1, trackPartId: 'chassis' }, frames: frames(1, 0) };

    const evaluation = $$evaluation.evaluate(result, [{ id: 'period-min', metric: 'period', operator: 'atLeast', target: 1.7, unit: 's' }]);

    assert.equal(evaluation.passed, false);

    if (evaluation.passed) return;

    assert.equal(evaluation.failures[0].measured, null);
    assert.match(evaluation.failures[0].reason, /Missing measurement/);
});

test('passing runs omit failure diagnostics', () => {

    const result = { config: { timeStep: 1, steps: 1, trackPartId: 'chassis' }, frames: frames(1, 6) };

    const evaluation = $$evaluation.evaluate(result, [{ id: 'distance', metric: 'forwardDistance', operator: 'atLeast', target: 5, unit: 'm' }]);

    assert.equal(evaluation.passed, true);
    assert.equal('failures' in evaluation, false);
});

test('legacy failure records without diagnostics still parse', () => {

    assert.equal(
        EvaluationResultZod.safeParse({
            passed: false,
            metrics: [],
            failures: [{ objectiveId: 'lift', reason: 'No motion' }],
        }).success,
        true,
    );
});
