import { placePoint, type Objectives, type Metrics, type SimulationResult, type Iteration, type EvaluationResult, type FailureDiagnostic, type TestPlan } from '@repo/types';

import { meets } from './compare.ts';
import { isDriven, measure } from './motion.ts';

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

            const { x, y, z, w } = pose.rotation;

            // An arc cosine would lose half the digits near 180°.
            tilt = Math.max(tilt, (2 * Math.atan2(Math.hypot(x, z), Math.hypot(y, w)) * 180) / Math.PI);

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

export interface EvaluationContext {
    tests?: TestPlan;
}

function involvedParts(result: SimulationResult, context: EvaluationContext) {

    const parts = [context.tests?.part, context.tests?.driver, result.config.trackPartId].filter((id): id is string => Boolean(id));

    return parts.filter((id, index) => parts.indexOf(id) === index).slice(0, 16);
}

function precedingEvents(result: SimulationResult, step: number) {

    const events: string[] = [];

    const phase = result.phases?.find((item) => step >= item.startStep && step <= item.endStep);

    if (phase) events.push('phase ' + phase.id);

    for (const [a, b] of result.contactPairs?.slice(0, 8) ?? []) events.push(('run contact ' + a + '/' + b).slice(0, 240));

    const contacts = result.frames[step]?.environmentContacts;

    if (contacts?.length) events.push(('environment ' + contacts.join(', ')).slice(0, 240));

    return events.slice(0, 12);
}

function diagnostic(result: SimulationResult, objective: Objectives[number], context: EvaluationContext, measured: number | null, reason: string): FailureDiagnostic {

    const last = result.frames[result.frames.length - 1];

    const step = last?.step ?? 0;

    const requirement = objective.metric + ' ' + objective.operator + ' ' + objective.target + ' ' + objective.unit;

    const parts = involvedParts(result, context);

    const events = precedingEvents(result, step);

    const phase = result.phases?.find((item) => step >= item.startStep && step <= item.endStep)?.id;

    return {
        objectiveId: objective.id,
        reason,
        requirement,
        metric: objective.metric,
        operator: objective.operator,
        expected: objective.target,
        measured,
        unit: objective.unit,
        time: step * result.config.timeStep,
        step,
        ...(phase ? { phase } : {}),
        ...(parts.length ? { parts } : {}),
        ...(events.length ? { events } : {}),
    };
}

function evaluate(result: SimulationResult, objectives: Objectives, context: EvaluationContext = {}): EvaluationResult {

    if (!objectives.length) throw new Error('Evaluation requires objectives');

    const metrics = calculate(result);

    const failures: FailureDiagnostic[] = [];

    for (const objective of objectives) {

        const { metric, unit, target } = objective;

        const measurement = metrics.find((m) => m.metric === metric && m.unit === unit);

        if (!measurement || !Number.isFinite(measurement.value)) {

            failures.push(diagnostic(result, objective, context, null, 'Missing measurement: ' + metric + ' (' + unit + ')'));
            continue;
        }

        const { value } = measurement;

        if (meets(value, objective)) continue;

        // Three decimals can hide a close miss.
        const shown = Number(value.toFixed(3)) === target ? String(value) : value.toFixed(3);

        const required = (objective.operator === 'atLeast' ? '≥ ' : '≤ ') + target;

        failures.push(diagnostic(result, objective, context, value, metric + ' measured ' + shown + ' ' + unit + ', required ' + required + ' ' + unit));
    }

    return failures.length ? { passed: false, metrics, failures } : { passed: true, metrics };
}

function compareIterations(previous: Iteration, current: Iteration, objectives?: Objectives): { changes: Metrics; outcome: 'improved' | 'unchanged' | 'regressed' } {

    if (previous.experimentId !== current.experimentId) throw new Error('Cannot compare different experiments');

    const changes = current.evaluation.metrics.flatMap((m) => {

        const old = previous.evaluation.metrics.find((v) => v.metric === m.metric && v.unit === m.unit);

        return old ? [{ ...m, value: m.value - old.value }] : [];
    });

    // The same target can have another ID in the checks that judged the other iteration.
    function penalty({ evaluation, objectives: own = objectives }: Iteration) {

        if (evaluation.passed) return 0;

        if (!own) return evaluation.failures.length;

        return evaluation.failures.reduce((sum, f) => {

            const goal = own.find((o) => o.id === f.objectiveId);

            const metric = evaluation.metrics.find((m) => m.metric === goal?.metric && m.unit === goal.unit);

            return sum + (goal && metric ? Math.abs(metric.value - goal.target) / (Math.abs(goal.target) || 1) : Infinity);
        }, 0);
    }

    const a = penalty(previous),
        b = penalty(current);

    return { changes, outcome: b < a ? 'improved' : b > a ? 'regressed' : 'unchanged' };
}

export const $$evaluation = { evaluate, compareIterations } as const;
export const $$metrics = { calculate, measure, isDriven } as const;
