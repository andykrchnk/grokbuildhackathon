import { DesignFormatError, meshMiddle, partBox, placePoint, testUnits, type CompiledDesign, type SimulationResult, type TestPlan, type Metrics } from '@repo/types';

import { meets } from './compare.ts';

function angles({ frames }: SimulationResult, id: string, axis: TestPlan['axis']) {

    let angle = 0;

    let previous = 0;

    return frames.map(({ transforms }, i) => {

        const q = transforms[id].rotation;

        const phase = 2 * Math.atan2(q[axis], q.w);

        const delta = phase - previous;

        if (i) angle += (Math.atan2(Math.sin(delta), Math.cos(delta)) * 180) / Math.PI;
        previous = phase;

        return angle;
    });
}

/** Whether a motor turns this part about the axis. Without one, its turns and what they do to the output cannot be counted. */
export function isDriven({ joints, parts }: CompiledDesign, driver: string, axis: TestPlan['axis']) {

    return (
        joints.some((j) => j.type === 'revolute' && j.motor && (j.partA === driver || j.partB === driver) && Math.abs(j.axis[axis]) > 0.999) &&
        parts.some((p) => p.id === driver && p.motion === 'dynamic')
    );
}

export function measure(design: CompiledDesign, result: SimulationResult, plan: TestPlan): Metrics {

    const { driver, axis, part, checks } = plan;

    const body = design.parts.find((p) => p.id === part);

    if (!body) throw new DesignFormatError('Missing measured part ' + part);

    const values: Partial<Record<keyof typeof testUnits, number>> = { partCount: design.parts.length };

    const { min, max } = partBox(body, 'turned');

    values.width = (max.x - min.x) * 1000;
    values.height = (max.y - min.y) * 1000;
    values.depth = (max.z - min.z) * 1000;

    // A part drawn in place has its origin elsewhere, where turning on the spot looks like travel.
    const middle = meshMiddle(body.mesh);

    const positions = result.frames.map((f) => placePoint(f.transforms[part], middle)[axis]);

    values.travel = Math.max(...positions) - Math.min(...positions);
    values.displacement = positions[positions.length - 1] - positions[0];

    const hinges = design.joints.filter((j) => j.type === 'revolute');

    if (hinges.length) {

        let gap = 0;

        for (const { transforms } of result.frames)
            for (const j of hinges) {

                const a = placePoint(transforms[j.partA], j.frameA.position);

                const b = placePoint(transforms[j.partB], j.frameB.position);

                gap = Math.max(gap, 1000 * Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
            }

        values.jointGap = gap;
    }

    const output = angles(result, part, axis);

    values.sweep = Math.max(...output) - Math.min(...output);

    if (driver) {

        if (!isDriven(design, driver, axis)) throw new DesignFormatError('Use a dynamic motor-driven ' + driver + ' about ' + axis);

        const input = angles(result, driver, axis);

        const direction = Math.sign(input[input.length - 1]) || 1;

        const target = checks.find((c) => c.metric === 'sweep' && c.operator === 'atLeast')?.target ?? 0;

        let low = 0,
            high = 0,
            start = 0,
            turns = 0,
            cycles = 0,
            error = 0,
            reverse = 0,
            sweep = Infinity;

        for (let i = 1; i < input.length; i++) {

            const delta = (input[i] - input[i - 1]) * direction;

            reverse += Math.max(0, -delta);

            const next = (turns + 1) * 360;

            if (input[i] * direction >= next) {

                // Interpolate at the exact input phase, independent of playback sampling.
                const fraction = (next - input[i - 1] * direction) / delta;

                const end = output[i - 1] + fraction * (output[i] - output[i - 1]);

                const range = Math.max(high, end) - Math.min(low, end);

                sweep = Math.min(sweep, range);

                if (meets(range, { operator: 'atLeast', target, unit: testUnits.sweep }) && range > Math.abs(end - start) + 0.01) cycles++;
                error = Math.max(error, Math.abs(end));
                turns++;
                low = high = start = end;
            }

            low = Math.min(low, output[i]);
            high = Math.max(high, output[i]);
        }

        values.turns = Math.abs(input[input.length - 1]) / 360;
        values.reverseTravel = reverse;
        values.cycles = cycles;
        values.sweep = turns ? sweep : 0;

        if (turns) values.returnError = error;
    }

    const metrics: Metrics = [];

    for (const metric of new Set(checks.map((c) => c.metric))) {

        const value = values[metric];

        if (value !== undefined) metrics.push({ metric, value, unit: testUnits[metric] });
    }

    if (driver && !metrics.some((m) => m.metric === 'turns')) metrics.push({ metric: 'turns', value: values.turns ?? 0, unit: testUnits.turns });

    return metrics;
}
