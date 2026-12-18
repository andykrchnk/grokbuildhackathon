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

export const EvaluationResultZod = z.discriminatedUnion('passed', [
    z.object({ passed: z.literal(true), metrics: MetricsZod }),
    z.object({ passed: z.literal(false), metrics: MetricsZod, failures: z.array(z.object({ objectiveId: IdentifierZod, reason: z.string().min(1) })).min(1) }),
]);
export type EvaluationResult = z.infer<typeof EvaluationResultZod>;
