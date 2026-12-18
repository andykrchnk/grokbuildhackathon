import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ArtifactZod, IterationZod, TaskZod } from './experiment.ts';
import { TransformZod } from './geometry.ts';
import { EvaluationResultZod } from './evaluation.ts';

export const AgentRequestZod = z
    .object({
        sessionId: IdentifierZod,
        experimentId: IdentifierZod,
        workspace: z.string().min(1),
        role: z.enum(['planner', 'observer', 'repair']).optional(),
        visualReview: z.boolean().optional(),
        message: z.string().trim().min(1).optional(),
        instructions: z.string().min(1),
        commands: z.array(z.string().min(1)).min(1),
        task: TaskZod,
        previousIterations: z.array(IterationZod),
    })
    .refine((r) => r.previousIterations.every((i) => i.experimentId === r.experimentId), 'Iteration belongs to another experiment');
export type AgentRequest = z.infer<typeof AgentRequestZod>;

const base = { eventId: IdentifierZod, experimentId: IdentifierZod, timestamp: z.iso.datetime() };

const agent = { ...base, sessionId: IdentifierZod };

const tool = { ...agent, callId: IdentifierZod, tool: z.string().min(1) };

export const AgentEventZod = z.discriminatedUnion('type', [
    z.object({ ...agent, type: z.literal('agent.started') }),
    z.object({ ...agent, type: z.literal('agent.message'), message: z.string() }),
    z.object({ ...tool, type: z.literal('agent.tool.started') }),
    z.object({ ...tool, type: z.literal('agent.tool.completed'), success: z.boolean() }),
]);
export type AgentEvent = z.infer<typeof AgentEventZod>;

export const ViewportCommandZod = z.discriminatedUnion('type', [
    z.object({ ...base, type: z.literal('viewport.focus'), partId: IdentifierZod }),
    z.object({ ...base, type: z.literal('viewport.highlight'), partIds: z.array(IdentifierZod) }),
    z.object({ ...base, type: z.literal('viewport.camera'), camera: TransformZod }),
    z.object({ ...base, type: z.literal('viewport.screenshot.requested'), requestId: IdentifierZod }),
]);
export type ViewportCommand = z.infer<typeof ViewportCommandZod>;

const iteration = { ...base, iterationId: IdentifierZod };

export const ExperimentEventZod = z.discriminatedUnion('type', [
    ...AgentEventZod.options,
    z.object({ ...agent, type: z.literal('agent.progress'), message: z.string(), iteration: IterationZod.optional() }),
    z.object({ ...agent, type: z.literal('agent.building') }),
    z.object({ ...agent, type: z.literal('agent.preview'), revision: z.int().positive(), requestId: z.uuid().optional() }),
    z.object({ ...agent, type: z.literal('agent.completed'), preview: z.boolean().optional() }),
    z.object({ ...agent, type: z.literal('agent.cancelled') }),
    z.object({ ...agent, type: z.literal('agent.failed'), reason: z.string() }),
    ...ViewportCommandZod.options,
    z.object({ ...base, type: z.literal('experiment.created') }),
    z.object({ ...iteration, type: z.literal('design.building') }),
    z.object({ ...iteration, type: z.literal('design.created') }),
    z.object({ ...iteration, type: z.literal('simulation.started') }),
    z.object({ ...iteration, type: z.literal('simulation.completed'), frameCount: z.int().nonnegative() }),
    z.object({ ...iteration, type: z.literal('evaluation.completed'), result: EvaluationResultZod }),
    z.object({ ...iteration, type: z.literal('iteration.created') }),
    z
        .object({ ...base, type: z.literal('artifact.created'), artifact: ArtifactZod })
        .refine((event) => event.artifact.experimentId === event.experimentId, 'Artifact belongs to another experiment'),
    z.object({ ...base, type: z.literal('experiment.completed') }),
    z.object({ ...base, type: z.literal('experiment.failed'), reason: z.string() }),
]);
export type ExperimentEvent = z.infer<typeof ExperimentEventZod>;
