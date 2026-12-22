import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { TransformZod, Vector3Zod } from './geometry.ts';

export const TestBindingZod = z.strictObject({
    part: IdentifierZod,
    driver: IdentifierZod.nullable(),
    covered: z.array(IdentifierZod).min(1).max(20),
});
export type TestBinding = z.infer<typeof TestBindingZod>;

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

export const SimulationPhaseZod = z.object({ id: IdentifierZod, startStep: z.int().nonnegative(), endStep: z.int().nonnegative() });
export type SimulationPhase = z.infer<typeof SimulationPhaseZod>;

export const SimulationResultZod = z
    .object({
        contactPairs: z
            .array(z.tuple([IdentifierZod, IdentifierZod]))
            .max(16)
            .optional(),
        /** Parts that never collide in this run: their simplified shapes overlap although the parts are clear. */
        passThrough: z.array(z.tuple([IdentifierZod, IdentifierZod])).optional(),
        /** Moving parts that start inside the ground or another fixed object, which throws them out. */
        buried: z.array(IdentifierZod).optional(),
        /** Middle of the tracked part in its own frame. Its origin may be anywhere, even outside the part. */
        trackedMiddle: Vector3Zod.optional(),
        config: SimulationConfigZod,
        binding: TestBindingZod.optional(),
        frames: z.array(SimulationFrameZod),
        phases: z.array(SimulationPhaseZod).optional(),
    })
    .superRefine((result, ctx) => {

        if (!result.phases) return;

        if (result.frames.length !== result.config.steps + 1 || result.frames.some((frame, index) => frame.step !== index))
            ctx.addIssue({ code: 'custom', message: 'Incomplete simulation' });

        if (result.config.trackPartId && result.frames.some((frame) => !frame.transforms[result.config.trackPartId!]))
            ctx.addIssue({ code: 'custom', message: 'Tracked body missing' });

        for (const phase of result.phases) {

            if (phase.endStep < phase.startStep || phase.endStep >= result.frames.length) ctx.addIssue({ code: 'custom', message: 'Invalid phase bounds' });
        }
    });
export type SimulationResult = z.infer<typeof SimulationResultZod>;
