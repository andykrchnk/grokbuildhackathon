import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { CompiledDesignZod, DesignSourceZod } from './design.ts';
import { SimulationConfigZod, SimulationResultZod } from './simulation.ts';
import { EnvironmentZod } from './environment.ts';
import { EvaluationResultZod, ObjectivesZod, TestPlanZod } from './evaluation.ts';

export const TaskZod = z.object({ simulation: SimulationConfigZod.optional(), requirements: z.string().trim().min(1) });
export type Task = z.infer<typeof TaskZod>;

export const ExperimentInputZod = z.object({ task: TaskZod, environment: EnvironmentZod, objectives: z.union([ObjectivesZod, z.tuple([]).readonly()]) });
export type ExperimentInput = z.infer<typeof ExperimentInputZod>;

export const ExperimentZod = ExperimentInputZod.extend({ id: IdentifierZod, tests: TestPlanZod.optional() });
export type Experiment = z.infer<typeof ExperimentZod>;

export const IterationZod = z.object({ id: IdentifierZod, experimentId: IdentifierZod, createdAt: z.iso.datetime(), evaluation: EvaluationResultZod });
export type Iteration = z.infer<typeof IterationZod>;

/** A saved design no check was run on. Its ID is the revision of its model. */
export const VersionZod = IterationZod.omit({ evaluation: true, experimentId: true });
export type Version = z.infer<typeof VersionZod>;

export const ArtifactZod = z.object({ id: IdentifierZod, experimentId: IdentifierZod, iterationId: IdentifierZod, mediaType: z.string().min(1), sizeBytes: z.int().nonnegative() });
export type Artifact = z.infer<typeof ArtifactZod>;

export const IterationSnapshotZod = z.object({ iteration: IterationZod, source: DesignSourceZod, design: CompiledDesignZod, simulation: SimulationResultZod });
export type IterationSnapshot = z.infer<typeof IterationSnapshotZod>;
