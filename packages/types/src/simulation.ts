import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { TransformZod } from './geometry.ts';

export const SimulationConfigZod = z.object({ timeStep: z.number().positive(), steps: z.int().positive(), trackPartId: IdentifierZod.optional() });
export type SimulationConfig = z.infer<typeof SimulationConfigZod>;

export const PhysicalMeasurementZod = z.object({ metric: IdentifierZod, value: z.number(), unit: z.string().min(1) });
export type PhysicalMeasurement = z.infer<typeof PhysicalMeasurementZod>;

export const SimulationFrameZod = z.object({
    environmentContacts: z.array(IdentifierZod).optional(),
    step: z.int().nonnegative(),
    transforms: z.record(IdentifierZod, TransformZod),
    measurements: z.array(PhysicalMeasurementZod),
});
export type SimulationFrame = z.infer<typeof SimulationFrameZod>;

export const SimulationResultZod = z.object({
    contactPairs: z
        .array(z.tuple([IdentifierZod, IdentifierZod]))
        .max(16)
        .optional(),
    config: SimulationConfigZod,
    frames: z.array(SimulationFrameZod),
});
export type SimulationResult = z.infer<typeof SimulationResultZod>;
