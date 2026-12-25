import { z } from 'zod';

import { ADDITIONS_MAX, CHAT_MESSAGE_MAX } from './addition.ts';
import { IdentifierZod, ModelIdZod } from './common.ts';
import { ArtifactZod, IterationZod, TaskZod } from './experiment.ts';
import { TransformZod } from './geometry.ts';
import { EvaluationResultZod } from './evaluation.ts';
import { TeamMemberZod } from './team.ts';

// Temporary drawing commands use world-space CAD coordinates in millimetres.
const coordinate = z.number().min(-1e6).max(1e6);

const point = z.tuple([coordinate, coordinate, coordinate]);

const length = z.number().min(0.001).max(1e6);

export const SketchPartZod = z.strictObject({
    id: IdentifierZod,
    name: z.string().trim().min(1).max(80),
    shapes: z
        .array(
            z.discriminatedUnion('type', [
                z.strictObject({ type: z.literal('box'), center: point, size: z.tuple([length, length, length]) }),
                z.strictObject({ type: z.literal('rod'), from: point, to: point, radius: length }).refine((s) => s.from.some((v, i) => v !== s.to[i])),
            ]),
        )
        .min(1)
        .max(24),
});
export type SketchPart = z.infer<typeof SketchPartZod>;

export const AgentRequestZod = z
    .object({
        sessionId: IdentifierZod,
        experimentId: IdentifierZod,
        workspace: z.string().min(1),
        /** A specialist works through host tools only; the other roles just read and answer. */
        role: z.enum(['planner', 'reviewer', 'observer', 'repair', 'sketch', 'specialist']).optional(),
        /** The provider's model for this session; absent means its default. */
        model: ModelIdZod.optional(),
        visualReview: z.boolean().optional(),
        message: z.string().trim().min(1).optional(),
        instructions: z.string().min(1),
        task: TaskZod,
        previousIterations: z.array(IterationZod),
    })
    .refine((r) => r.previousIterations.every((i) => i.experimentId === r.experimentId), 'Iteration belongs to another experiment');
export type AgentRequest = z.infer<typeof AgentRequestZod>;

const base = { eventId: IdentifierZod, experimentId: IdentifierZod, timestamp: z.iso.datetime() };

/** `actor` names the specialist that caused the event; the lead agent leaves it out. */
const agent = { ...base, sessionId: IdentifierZod, actor: z.string().min(1).max(60).optional() };

const tool = { ...agent, callId: IdentifierZod, tool: z.string().min(1) };

export const AgentEventZod = z.discriminatedUnion('type', [
    z.object({ ...agent, type: z.literal('agent.started') }),
    z.object({ ...agent, type: z.literal('agent.message'), message: z.string() }),
    // `label` says what the call does and `detail` what came out, in one line each. Never raw arguments or results.
    z.object({ ...tool, type: z.literal('agent.tool.started'), label: z.string().max(400).optional() }),
    z.object({ ...tool, type: z.literal('agent.tool.completed'), success: z.boolean(), detail: z.string().max(400).optional() }),
    // A short line for people watching the run; never part of the reply. Every kind except
    // `status`, which only says what is happening right now, is kept in the run's activity log.
    z.object({
        ...agent,
        type: z.literal('agent.progress'),
        message: z.string(),
        kind: z.enum(['status', 'thought', 'stage', 'note']).optional(),
        /** Who a note is for; absent when it is for the whole team. */
        to: z.string().min(1).max(60).optional(),
        iteration: IterationZod.optional(),
    }),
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
    z.object({ ...agent, type: z.literal('agent.sketch'), part: SketchPartZod }),
    z.object({ ...agent, type: z.literal('agent.motion'), revision: z.int().positive(), time: z.number().nonnegative(), transforms: z.record(IdentifierZod, TransformZod) }),
    z.object({ ...agent, type: z.literal('agent.building') }),
    // The whole team as it is now, lead first; sent whenever anyone in it changes.
    z.object({ ...agent, type: z.literal('agent.team'), members: z.array(TeamMemberZod).max(20) }),
    // The user wrote to the run while it works, and later: the agent has read it.
    z.object({ ...agent, type: z.literal('agent.addition'), additionId: IdentifierZod, text: z.string().min(1).max(CHAT_MESSAGE_MAX) }),
    z.object({ ...agent, type: z.literal('agent.addition.read'), additionIds: z.array(IdentifierZod).min(1).max(ADDITIONS_MAX) }),
    z.object({ ...agent, type: z.literal('agent.preview'), revision: z.int().positive() }),
    // The picture a reviewer is about to judge, as base64: two views of the design, or eight frames of its iteration's simulation.
    z.object({ ...agent, type: z.literal('agent.review'), iterationId: IdentifierZod.optional(), png: z.base64() }),
    z.object({ ...agent, type: z.literal('agent.completed'), preview: z.boolean().optional() }),
    // `preview` says the latest version that builds was saved, so viewers should load it.
    // `reason` says where the latest version is when it did not replace the saved design.
    z.object({ ...agent, type: z.literal('agent.cancelled'), reason: z.string().optional(), preview: z.boolean().optional() }),
    z.object({ ...agent, type: z.literal('agent.failed'), reason: z.string(), preview: z.boolean().optional() }),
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
