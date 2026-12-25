export const terrainInstructions = `You are the independent terrain evaluator. Return only JSON {"width":3,"sections":[{"run":2,"angle":15,"step":0,"gap":0}]}. Invent the course to match the user request. A level 1 m approach is already supplied. Specify 1-24 consecutive sections before the automatically added long level finish platform. run = horizontal metres (0.05 to 10), angle = degrees uphill (-40 to 40), step = vertical offset at start (-0.4 to 0.4 m), gap = empty horizontal space before section (0 to 1 m), width = track width (2 to 8 m). Use multiple sections for bumps, hills or stairs. Respect exact requested slopes. Total runs plus gaps plus approach must leave at least 0.5 m for the finish within requested travel distance. No tools or commentary.`;

import { z } from 'zod';

import { DesignFormatError } from '@repo/types';
import { $$harness } from '@repo/harness';

import { jsonIn } from './json-answer.ts';

const STEEPEST = 'slopes can be at most 40°.';

const RUN = 'a section can be 0.05 to 10 m long.';

const STEP = 'a step can be at most 0.4 m high.';

const GAP = 'a gap can be at most 1 m long.';

const WIDTH = 'a track can be 2 to 8 m wide.';

const CourseZod = z.strictObject({
    width: z.number().min(2, WIDTH).max(8, WIDTH),
    sections: z
        .array(
            z.strictObject({
                run: z.number().min(0.05, RUN).max(10, RUN),
                angle: z.number().min(-40, STEEPEST).max(40, STEEPEST),
                step: z.number().min(-0.4, STEP).max(0.4, STEP).default(0),
                gap: z.number().min(0, GAP).max(1, GAP).default(0),
            }),
        )
        .min(1, 'it has no sections.')
        .max(24, 'it can have at most 24 sections.'),
});

/** The course that a planner answered with, or why it is none. */
function readCourse(response: string) {

    const unusable = 'the planner sent no usable course. Try again.';

    let answer: unknown;

    try {

        answer = jsonIn(response);
    } catch {

        return { problem: unusable };
    }

    const { data, error } = CourseZod.safeParse(answer);

    if (data) return data;

    // Only a limit has words for the user. Anything else is a mistake in the format.
    return { problem: error.issues.find(({ code }) => code === 'too_big' || code === 'too_small')?.message ?? unusable };
}

/** The request with the course it is judged on. A refusal says what was wrong with the course. */
export function terrainPlan(input: Parameters<typeof $$harness.plan>[0], response: string) {

    const refuse = (problem: string) => new DesignFormatError('Could not generate a valid course: ' + problem);

    const { requirements } = input.task;

    // What the request leaves open is no fault of the course, and only the user can add it.
    const trip = $$harness.readTrip(requirements);

    if ('problem' in trip) throw refuse(trip.problem);

    const spec = readCourse(response);

    if ('problem' in spec) throw refuse(spec.problem);

    const length = Math.round(spec.sections.reduce((x, s) => x + s.run + s.gap, 1) * 100) / 100;

    if (length > trip.metres - 0.5)
        throw refuse(`it takes ${length} m, but the vehicle travels ${trip.metres} m and needs 0.5 m of that for the finish. Ask for a longer distance or fewer obstacles.`);

    const angle = Number(requirements.match(/(\d+(?:\.\d+)?)[ -]*(?:°|deg)/i)?.[1] ?? NaN);

    if (angle > 40) throw refuse(`the request asks for a slope of ${angle}°, but ${STEEPEST}`);

    if (!Number.isNaN(angle) && !spec.sections.some((s) => Math.abs(s.angle) === angle)) throw refuse(`it has no slope of ${angle}°, which the request asks for. Try again.`);

    return $$harness.plan(input, spec);
}

export function needsTerrain(text: string) {

    return (
        /\b(vehicle|rover|car|buggy|cart)\b/i.test(text) &&
        /\b(terrain|ramps?|slopes?|inclines?|platforms?|gaps?|steps?|stairs?|bumps?|hills?|obstacles?|uneven|rough|rocky|downhill|uphill|ditch|ridges?)\b/i.test(text)
    );
}
