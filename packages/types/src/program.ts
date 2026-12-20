import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { Vector3Zod } from './geometry.ts';
import { MotorZod } from './design.ts';

const DriveOperationZod = z.strictObject({ type: z.literal('drive'), jointId: IdentifierZod, motor: MotorZod });

const ServoOperationZod = z.strictObject({
    type: z.literal('servo'),
    jointId: IdentifierZod,
    target: z.number(),
    gain: z.number().positive(),
    damping: z.number().nonnegative(),
    limit: z.number().positive(),
});

const ProbeZod = z
    .strictObject({ id: IdentifierZod, partA: IdentifierZod, partB: IdentifierZod })
    .refine(({ partA, partB }) => partA !== partB, 'A contact probe needs two different bodies');

const ReleaseOperationZod = z.strictObject({ type: z.literal('release'), jointId: IdentifierZod });

const WaitOperationZod = z.strictObject({ type: z.literal('wait'), seconds: z.number().positive().max(30) });

const ForceOperationZod = z.strictObject({ type: z.literal('force'), partId: IdentifierZod, force: Vector3Zod, seconds: z.number().positive().max(30) });

const TorqueOperationZod = z.strictObject({ type: z.literal('torque'), partId: IdentifierZod, torque: Vector3Zod, seconds: z.number().positive().max(30) });

const SpawnOperationZod = z.strictObject({
    type: z.literal('spawn'),
    partId: IdentifierZod,
    size: Vector3Zod.refine(({ x, y, z }) => Math.min(x, y, z) > 0, 'Expected a positive box size'),
    position: Vector3Zod,
    density: z.number().positive().default(500),
    friction: z.number().nonnegative().default(0.4),
});

export const ExperimentOperationZod: z.ZodType<ExperimentOperation> = z.lazy(() =>
    z.discriminatedUnion('type', [
        DriveOperationZod,
        ServoOperationZod,
        TorqueOperationZod,
        ReleaseOperationZod,
        WaitOperationZod,
        ForceOperationZod,
        SpawnOperationZod,
        z.strictObject({ type: z.literal('repeat'), count: z.int().min(1).max(8), operations: z.array(ExperimentOperationZod).min(1).max(12) }),
    ]),
);

export type ExperimentOperation =
    | z.infer<typeof DriveOperationZod>
    | z.infer<typeof ServoOperationZod>
    | z.infer<typeof TorqueOperationZod>
    | z.infer<typeof ReleaseOperationZod>
    | z.infer<typeof WaitOperationZod>
    | z.infer<typeof ForceOperationZod>
    | z.infer<typeof SpawnOperationZod>
    | { type: 'repeat'; count: number; operations: ExperimentOperation[] };

export const ExperimentProgramZod = z
    .strictObject({
        timeStep: z
            .number()
            .positive()
            .max(1 / 30),
        probes: z
            .array(ProbeZod)
            .max(16)
            .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate probe ID')
            .optional(),
        trackPartId: IdentifierZod.optional(),
        operations: z.array(ExperimentOperationZod).min(1).max(24),
    })
    .superRefine((program, ctx) => {

        const seconds = duration(program.operations);

        if (!(seconds > 0)) ctx.addIssue({ code: 'custom', message: 'Program needs a wait, force or torque duration' });

        if (seconds > 30) ctx.addIssue({ code: 'custom', message: 'Program exceeds 30 seconds' });

        if (depth(program.operations) > 3) ctx.addIssue({ code: 'custom', message: 'Repeat nesting exceeds 3 levels' });

        if (expandedCount(program.operations) > 64) ctx.addIssue({ code: 'custom', message: 'Expanded program exceeds 64 operations' });
    });
export type ExperimentProgram = z.infer<typeof ExperimentProgramZod>;

export function duration(operations: ExperimentOperation[]): number {

    return operations.reduce((sum, operation) => {

        if ('seconds' in operation) return sum + operation.seconds;

        if (operation.type === 'repeat') return sum + operation.count * duration(operation.operations);

        return sum;
    }, 0);
}

export function depth(operations: ExperimentOperation[]): number {

    return operations.reduce((max, operation) => Math.max(max, operation.type === 'repeat' ? 1 + depth(operation.operations) : 0), 0);
}

export function expandedCount(operations: ExperimentOperation[]): number {

    return operations.reduce((sum, operation) => sum + (operation.type === 'repeat' ? operation.count * expandedCount(operation.operations) : 1), 0);
}
