export const terrainInstructions = `You are the independent terrain evaluator. Return only JSON {"width":3,"sections":[{"run":2,"angle":15,"step":0,"gap":0}]}. Invent the course to match the user request. A level 1 m approach is already supplied. Specify 1-24 consecutive sections before the automatically added long level finish platform. run = horizontal metres (0.05 to 10), angle = degrees uphill (-40 to 40), step = vertical offset at start (-0.4 to 0.4 m), gap = empty horizontal space before section (0 to 1 m), width = track width (2 to 8 m). Use multiple sections for bumps, hills or stairs. Respect exact requested slopes. Total runs plus gaps plus approach must leave at least 0.5 m for the finish within requested travel distance. No tools or commentary.`;

import { z } from 'zod';

import { DesignFormatError } from '@repo/types';
import { $$harness } from '@repo/harness';

const CourseZod = z.strictObject({
    width: z.number().min(2).max(8),
    sections: z
        .array(
            z.strictObject({
                run: z.number().min(0.05).max(10),
                angle: z.number().min(-40).max(40),
                step: z.number().min(-0.4).max(0.4).default(0),
                gap: z.number().min(0).max(1).default(0),
            }),
        )
        .min(1)
        .max(24),
});

export function terrainPlan(input: Parameters<typeof $$harness.plan>[0], response: string) {

    const spec = CourseZod.parse(JSON.parse(response.replace(/^```(?:json)?\s*|\s*```$/gi, '')));

    const plan = $$harness.plan(input, spec);

    const distance = plan.objectives.find((o) => o.metric === 'forwardDistance')?.target;

    const angle = input.task.requirements.match(/(\d+(?:\.\d+)?)[ -]*(?:°|deg)/i);

    if (!distance || spec.sections.reduce((x, s) => x + s.run + s.gap, 1) > distance - 0.5 || (angle && !spec.sections.some((s) => Math.abs(s.angle) === Number(angle[1]))))
        throw new DesignFormatError('Terrain must fit the driving distance and requested incline.');

    return plan;
}

export function needsTerrain(text: string) {

    return (
        /\b(vehicle|rover|car|buggy|cart)\b/i.test(text) &&
        /\b(terrain|ramps?|slopes?|inclines?|platforms?|gaps?|steps?|stairs?|bumps?|hills?|obstacles?|uneven|rough|rocky|downhill|uphill|ditch|ridges?)\b/i.test(text)
    );
}
