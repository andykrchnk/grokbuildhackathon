import { placePoint, type Objectives, type Metrics, type SimulationResult, type Iteration, type EvaluationResult } from '@repo/types';

import { measure } from './motion.ts';

function calculate({ config, frames, trackedMiddle = { x: 0, y: 0, z: 0 } }: SimulationResult): Metrics {

    if (frames.length !== config.steps + 1 || frames.some((frame, index) => frame.step !== index)) throw new Error('Incomplete simulation');

    const metrics: Metrics = [];

    const id = config.trackPartId;

    if (id) {

        const poses = frames.map((frame) => frame.transforms[id]);

        if (poses.some((pose) => !pose)) throw new Error('Tracked body missing');

        const points = poses.map((pose) => placePoint(pose, trackedMiddle));

        let tilt = 0;

        const crossings: number[] = [];

        for (const [index, pose] of poses.entries()) {

            const { x, z } = pose.rotation;

            tilt = Math.max(tilt, (Math.acos(Math.max(-1, 1 - 2 * (x * x + z * z))) * 180) / Math.PI);

            if (index && points[index - 1].x > 0 && points[index].x <= 0) crossings.push(index);
        }

        metrics.push(
            { metric: 'lateralDrift', value: Math.max(...points.map((p) => Math.abs(p.z - points[0].z))), unit: 'm' },
            { metric: 'forwardDistance', value: points[points.length - 1].x - points[0].x, unit: 'm' },
            { metric: 'maximumTilt', value: tilt, unit: 'deg' },
        );

        if (crossings.length > 1)
            metrics.push({ metric: 'period', value: ((crossings[crossings.length - 1] - crossings[0]) * config.timeStep) / (crossings.length - 1), unit: 's' });
    }

    const peaks = new Map<string, Metrics[number]>();

    for (const frame of frames) {

        for (const sample of frame.measurements) {

            const value = sample.metric === 'displacement' ? sample.value : Math.abs(sample.value);

            if (value > (peaks.get(sample.metric)?.value ?? -Infinity)) peaks.set(sample.metric, { ...sample, value });
        }
    }

    return [...metrics, ...peaks.values()];
}

function evaluate(result: SimulationResult, objectives: Objectives): EvaluationResult {

    if (!objectives.length) throw new Error('Evaluation requires objectives');

    const metrics = calculate(result);

    const failures: { objectiveId: string; reason: string }[] = [];

    for (const objective of objectives) {

        const { id, metric, unit, target, operator } = objective;

        const measurement = metrics.find((m) => m.metric === metric && m.unit === unit);

        if (!measurement || !Number.isFinite(measurement.value)) {

            failures.push({ objectiveId: id, reason: 'Missing measurement: ' + metric + ' (' + unit + ')' });
            continue;
        }

        const minimum = operator === 'atLeast';

        if (minimum ? measurement.value < target : measurement.value > target)
            failures.push({
                objectiveId: id,
                reason: metric + ' measured ' + measurement.value.toFixed(3) + ' ' + unit + ', required ' + (minimum ? '≥ ' : '≤ ') + target + ' ' + unit,
            });
    }

    return failures.length ? { passed: false, metrics, failures } : { passed: true, metrics };
}

function compareIterations(previous: Iteration, current: Iteration, objectives?: Objectives): { changes: Metrics; outcome: 'improved' | 'unchanged' | 'regressed' } {

    if (previous.experimentId !== current.experimentId) throw new Error('Cannot compare different experiments');

    const changes = current.evaluation.metrics.flatMap((m) => {

        const old = previous.evaluation.metrics.find((v) => v.metric === m.metric && v.unit === m.unit);

        return old ? [{ ...m, value: m.value - old.value }] : [];
    });

    function penalty({ evaluation }: Iteration) {

        if (evaluation.passed) return 0;

        if (!objectives) return evaluation.failures.length;

        return evaluation.failures.reduce((sum, f) => {

            const goal = objectives.find((o) => o.id === f.objectiveId);

            const metric = evaluation.metrics.find((m) => m.metric === goal?.metric && m.unit === goal.unit);

            return sum + (goal && metric ? Math.abs(metric.value - goal.target) / (Math.abs(goal.target) || 1) : Infinity);
        }, 0);
    }

    const a = penalty(previous),
        b = penalty(current);

    return { changes, outcome: b < a ? 'improved' : b > a ? 'regressed' : 'unchanged' };
}

export const $$evaluation = { evaluate, compareIterations } as const;
export const $$metrics = { calculate, measure } as const;
