import { initTRPC, TRPCError } from '@trpc/server';
import { z } from 'zod';

import { $$experiment, $$artifact, type ExperimentStore } from '@repo/harness';
import { $$agent, type Agent } from '@repo/agent';
import { IdentifierZod, ExperimentInputZod, ExperimentEventZod, NotImplementedError, type ExperimentEvent, type Artifact } from '@repo/types';

export interface ServerContext {
    store: ExperimentStore;
    agentForExperiment?: (experimentId: string) => Agent | undefined;
    events?: (experimentId: string, signal: AbortSignal | undefined) => AsyncIterable<ExperimentEvent>;
}

const t = initTRPC.context<ServerContext>().create({
    isDev: false,
    errorFormatter({ shape, error }) {

        if (error.code === 'INTERNAL_SERVER_ERROR') return { ...shape, message: 'Server operation failed' };

        return shape;
    },
});

const procedure = t.procedure.use(async ({ next }) => {

    const result = await next();

    if (!result.ok && result.error.cause instanceof NotImplementedError) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: result.error.cause.message });

    if (!result.ok && result.error.cause && 'code' in result.error.cause && result.error.cause.code === 'ENOENT')
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Experiment or snapshot not found' });

    return result;
});

const experiment = z.object({ experimentId: IdentifierZod });

const artifact = experiment.extend({ artifactId: IdentifierZod });

const session = experiment.extend({ sessionId: IdentifierZod });

export const appRouter = t.router({
    experiment: {
        create: procedure.input(ExperimentInputZod).mutation(({ ctx, input }) => $$experiment.create({ ...ctx.store, experimentId: crypto.randomUUID() }, input)),
        get: procedure.input(experiment).query(({ ctx, input }) => $$experiment.get({ ...ctx.store, ...input })),
        list: procedure.query(({ ctx }) => $$experiment.list(ctx.store)),
        getIterations: procedure.input(experiment).query(({ ctx, input }) => $$experiment.getIterations({ ...ctx.store, ...input })),
    },
    agent: {
        sendMessage: procedure.input(experiment.extend({ message: z.string().trim().min(1) })).mutation(async (): Promise<{ sessionId: string }> => {

            throw new NotImplementedError('Agent session creation');
        }),
        cancel: procedure.input(session).mutation(async ({ ctx, input }) => {

            const agent = ctx.agentForExperiment?.(input.experimentId);

            if (!agent) throw new NotImplementedError('Agent cancellation');
            await $$agent.cancel(agent, input.sessionId);
        }),
        events: procedure.input(experiment).subscription(async function* ({ ctx, input, signal }): AsyncGenerator<ExperimentEvent> {

            if (!ctx.events) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: new NotImplementedError('Event transport').message });

            for await (const raw of ctx.events(input.experimentId, signal)) {

                const event = ExperimentEventZod.parse(raw);

                if (event.experimentId !== input.experimentId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Event belongs to another experiment' });
                yield event;
            }
        }),
    },
    artifact: {
        get: procedure.input(artifact).query(({ ctx, input }) => $$artifact.get({ ...ctx.store, experimentId: input.experimentId }, input.artifactId)),
        download: procedure.input(artifact).query(async (): Promise<{ url: string }> => {

            throw new NotImplementedError('Artifact download');
        }),
    },
    viewport: {
        submitScreenshot: procedure.input(experiment.extend({ requestId: IdentifierZod, artifactId: IdentifierZod })).mutation(async (): Promise<Artifact> => {

            throw new NotImplementedError('Screenshot submission');
        }),
    },
});
export type AppRouter = typeof appRouter;
