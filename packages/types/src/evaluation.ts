import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { PhysicalMeasurementZod } from './simulation.ts';

export const ObjectiveZod = z.object({ id: IdentifierZod, metric: IdentifierZod, operator: z.enum(['atLeast', 'atMost']), target: z.number(), unit: z.string().min(1) }).readonly();
export type Objective = z.infer<typeof ObjectiveZod>;

export const ObjectivesZod = z
    .array(ObjectiveZod)
    .min(1)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate objective ID')
    .readonly();
export type Objectives = z.infer<typeof ObjectivesZod>;

export const MetricsZod = z.array(PhysicalMeasurementZod);
export type Metrics = z.infer<typeof MetricsZod>;

export const FailureDiagnosticZod = z.object({
    objectiveId: IdentifierZod,
    reason: z.string().min(1),
    requirement: z.string().min(1).optional(),
    metric: IdentifierZod.optional(),
    operator: z.enum(['atLeast', 'atMost']).optional(),
    expected: z.number().optional(),
    measured: z.number().nullable().optional(),
    unit: z.string().min(1).optional(),
    time: z.number().nonnegative().optional(),
    step: z.int().nonnegative().optional(),
    phase: IdentifierZod.optional(),
    parts: z.array(IdentifierZod).max(16).optional(),
    events: z.array(z.string().trim().min(1).max(240)).max(12).optional(),
});
export type FailureDiagnostic = z.infer<typeof FailureDiagnosticZod>;

export const EvaluationResultZod = z.discriminatedUnion('passed', [
    z.object({ passed: z.literal(true), metrics: MetricsZod }),
    z.object({ passed: z.literal(false), metrics: MetricsZod, failures: z.array(FailureDiagnosticZod).min(1) }),
]);
export type EvaluationResult = z.infer<typeof EvaluationResultZod>;

export const testUnits = {
    sweep: 'deg',
    cycles: 'cycles',
    returnError: 'deg',
    jointGap: 'mm',
    turns: 'turns',
    reverseTravel: 'deg',
    travel: 'm',
    displacement: 'm',
    width: 'mm',
    height: 'mm',
    depth: 'mm',
    partCount: 'parts',
    speed: 'm/s',
    angularSpeed: 'rad/s',
    acceleration: 'm/s²',
    maximumTilt: 'deg',
    forwardDistance: 'm',
    lateralDrift: 'm',
    motorTorque: 'N·m',
    motorWork: 'J',
    period: 's',
} as const;

export const TestPlanZod = z
    .strictObject({
        seconds: z.number().min(0.1).max(30),
        part: IdentifierZod,
        axis: z.enum(['x', 'y', 'z']),
        driver: IdentifierZod.nullable(),
        checks: z
            .array(
                z.strictObject({
                    metric: z.enum(Object.keys(testUnits) as (keyof typeof testUnits)[]),
                    operator: z.enum(['atLeast', 'atMost']),
                    target: z.number().min(-1e6).max(1e6),
                }),
            )
            .max(20),
        unsupported: z.array(z.string().trim().min(1).max(240)).max(12),
    })
    .superRefine(({ checks, driver, part }, ctx) => {

        if (checks.some((c) => ['cycles', 'returnError', 'reverseTravel', 'turns'].includes(c.metric)) && (!driver || driver === part))
            ctx.addIssue({ code: 'custom', message: 'Specify a separate rotary driver' });

        if (checks.some((c) => c.metric === 'cycles') && !checks.some((c) => c.metric === 'sweep' && c.operator === 'atLeast' && c.target > 0))
            ctx.addIssue({ code: 'custom', message: 'Specify minimum sweep for complete cycles' });
    });
export type TestPlan = z.infer<typeof TestPlanZod>;
