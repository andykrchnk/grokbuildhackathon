import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { CompiledDesignZod, DesignSourceZod } from './design.ts';
import { SimulationResultZod } from './simulation.ts';
import { EnvironmentZod } from './environment.ts';
import { EvaluationResultZod, ObjectivesZod } from './evaluation.ts';

export const TaskZod = z.object({ requirements: z.string().trim().min(1) });
export type Task = z.infer<typeof TaskZod>;

export const ExperimentInputZod = z.object({ task: TaskZod, environment: EnvironmentZod, objectives: z.union([ObjectivesZod, z.tuple([]).readonly()]) });
export type ExperimentInput = z.infer<typeof ExperimentInputZod>;

export const ExperimentZod = ExperimentInputZod.extend({ id: IdentifierZod });
export type Experiment = z.infer<typeof ExperimentZod>;

export const IterationZod = z.object({ id: IdentifierZod, experimentId: IdentifierZod, createdAt: z.iso.datetime(), evaluation: EvaluationResultZod });
export type Iteration = z.infer<typeof IterationZod>;

export const ArtifactZod = z.object({ id: IdentifierZod, experimentId: IdentifierZod, iterationId: IdentifierZod, mediaType: z.string().min(1), sizeBytes: z.int().nonnegative() });
export type Artifact = z.infer<typeof ArtifactZod>;

export const IterationSnapshotZod = z.object({ iteration: IterationZod, source: DesignSourceZod, design: CompiledDesignZod, simulation: SimulationResultZod });
export type IterationSnapshot = z.infer<typeof IterationSnapshotZod>;
