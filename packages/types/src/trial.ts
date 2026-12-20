import { z } from 'zod';

import { DesignPreviewZod } from './design.ts';
import { SimulationResultZod } from './simulation.ts';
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

export const TrialRecordingZod = z.object({
    title: z.string().min(1).max(200),
    recordings: z
        .array(
            z.object({
                label: z.string(),
                summary: z.string(),
                diagnosis: z.string(),
                design: DesignPreviewZod,
                environment: EnvironmentZod,
                simulation: SimulationResultZod.refine(
                    (s) => s.frames.length > 0 && s.frames.length === s.config.steps + 1 && s.frames.every((f, i) => f.step === i),
                    'Invalid playback frames',
                ),
                checks: z.array(
                    z.object({
                        id: IdentifierZod,
                        unit: z.string().optional(),
                        observed: z.number(),
                        target: z.number(),
                        passed: z.boolean(),
                        operator: z.enum(['atLeast', 'atMost']),
                        time: z.number(),
                    }),
                ),
            }),
        )
        .min(1)
        .max(32),
});
export type TrialRecording = z.infer<typeof TrialRecordingZod>;
