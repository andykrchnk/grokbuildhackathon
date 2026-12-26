import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { CompiledDesignZod, DesignSourceZod } from './design.ts';
import { SimulationConfigZod, SimulationResultZod } from './simulation.ts';
import { EnvironmentZod } from './environment.ts';
import { AnyObjectivesZod, CheckSetInfoZod, EvaluationResultZod, MeasuredPartsZod, TestPlanZod } from './evaluation.ts';

export const TaskZod = z.object({ simulation: SimulationConfigZod.optional(), requirements: z.string().trim().min(1) });
export type Task = z.infer<typeof TaskZod>;

export const ExperimentInputZod = z.object({ task: TaskZod, environment: EnvironmentZod, objectives: AnyObjectivesZod });
export type ExperimentInput = z.infer<typeof ExperimentInputZod>;

export const ExperimentZod = ExperimentInputZod.extend({ id: IdentifierZod, tests: TestPlanZod.optional(), checkSet: CheckSetInfoZod.optional() });
export type Experiment = z.infer<typeof ExperimentZod>;

export const IterationZod = z.object({
    id: IdentifierZod,
    experimentId: IdentifierZod,
    createdAt: z.iso.datetime(),
    evaluation: EvaluationResultZod,
    /** The number of the frozen checks that judged it; absent for the first ones. */
    checkSet: z.int().min(2).optional(),
    /** The targets of those checks. */
    objectives: AnyObjectivesZod.optional(),
    /** What those targets are about. A reviewer can have found the parts under other IDs, which the simulation then says. */
    measured: MeasuredPartsZod.optional(),
    /** Whether they left a requirement of that time unmeasured. */
    unmeasured: z.boolean().optional(),
});
export type Iteration = z.infer<typeof IterationZod>;

/** Messages of the user that nobody has searched for new targets yet. `tries`: how often the search gave no usable answer. */
export const UnreadMessagesZod = z.array(z.strictObject({ text: z.string().min(1), tries: z.int().nonnegative() }));
export type UnreadMessages = z.infer<typeof UnreadMessagesZod>;

/** A saved design no check was run on. Its ID is the revision of its model. */
export const VersionZod = IterationZod.pick({ id: true, createdAt: true });
export type Version = z.infer<typeof VersionZod>;

export const ArtifactZod = z.object({ id: IdentifierZod, experimentId: IdentifierZod, iterationId: IdentifierZod, mediaType: z.string().min(1), sizeBytes: z.int().nonnegative() });
export type Artifact = z.infer<typeof ArtifactZod>;

export const IterationSnapshotZod = z.object({ iteration: IterationZod, source: DesignSourceZod, design: CompiledDesignZod, simulation: SimulationResultZod });
export type IterationSnapshot = z.infer<typeof IterationSnapshotZod>;
