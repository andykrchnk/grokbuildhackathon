import { DesignFormatError, type Trial, type SimulationResult, type Vector3 } from '@repo/types';

function distance(a: Vector3, b: Vector3) {

    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function evaluate(checks: Trial['checks'], { frames, config }: SimulationResult) {

    return checks.map((check) => {

        const { start, end, subject, metric, target, operator, other } = check;

        const from = Math.max(0, Math.ceil(start / config.timeStep - 1e-8)),
            to = Math.floor(end / config.timeStep + 1e-8);

        if (from > to || end > config.steps * config.timeStep + 1e-8) throw new DesignFormatError('Outside recorded interval: ' + check.id);

        const origin = frames[from]?.transforms[subject]?.position;

        let observed = operator === 'atLeast' ? Infinity : -Infinity;

        let step = from;

        for (let i = from; i <= to; i++) {

            const frame = frames[i],
                position = frame?.transforms[subject]?.position,
                velocity = frame?.velocities?.[subject];

            const reference = other ? frame?.transforms[other]?.position : origin;

            let value: number | undefined;

            if (metric === 'force') value = frame?.forces?.[subject];
            else if (metric === 'speed') value = velocity && Math.hypot(velocity.x, velocity.y, velocity.z);
            else if (metric === 'distance' || metric === 'displacement') value = position && reference && distance(position, reference);
            else value = position?.[metric];

            if (value === undefined || !Number.isFinite(value)) throw new DesignFormatError('Missing observation for ' + check.id + ' at step ' + i);

            if (operator === 'atLeast' ? value < observed : value > observed) {

                observed = value;
                step = i;
            }
        }

        return { ...check, observed, time: step * config.timeStep, passed: operator === 'atLeast' ? observed >= target : observed <= target };
    });
}

export const $$trialEvaluation = { evaluate } as const;
