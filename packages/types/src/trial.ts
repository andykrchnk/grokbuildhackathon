import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { EnvironmentZod } from './environment.ts';
import { ExperimentProgramZod } from './program.ts';

const CheckZod = z
    .strictObject({
        id: IdentifierZod,
        metric: z.enum(['force', 'displacement', 'distance', 'speed', 'x', 'y', 'z']),
        subject: IdentifierZod,
        other: IdentifierZod.optional(),
        start: z.number().nonnegative(),
        end: z.number().positive(),
        operator: z.enum(['atLeast', 'atMost']),
        target: z.number(),
    })
    .refine(
        (c) =>
            c.start < c.end &&
            !(c.metric === 'displacement' && c.operator === 'atLeast' && c.target > 0) &&
            (c.metric === 'distance' ? !!c.other && c.other !== c.subject : !c.other),
        'Invalid check interval or distance reference',
    );

export const TrialZod = z.strictObject({
    environment: EnvironmentZod.refine(
        (e) => e.objects.length <= 16 && e.objects.every((o) => o.shape.type === 'box' || o.shape.type === 'sphere'),
        'Use at most 16 box or sphere fixtures',
    ),
    program: ExperimentProgramZod,
    checks: z
        .array(CheckZod)
        .min(1)
        .max(24)
        .refine((a) => new Set(a.map((c) => c.id)).size === a.length, 'Duplicate check ID'),
});
export type Trial = z.infer<typeof TrialZod>;
