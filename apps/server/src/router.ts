import { open, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

import { initTRPC, TRPCError } from '@trpc/server';
import { z } from 'zod';

import { StalePreviewError, $$harness, $$experiment, $$artifact, type ExperimentStore } from '@repo/harness';
import {
    IdentifierZod,
    TrialRecordingZod,
    ExperimentInputZod,
    ExperimentEventZod,
    DesignCreateInputZod,
    DesignIdInputZod,
    SendMessageInputZod,
    NotImplementedError,
    type ExperimentEvent,
    type SendMessageResult,
} from '@repo/types';

import { needsTerrain } from './terrain.ts';
import { $$chat } from './chat.ts';
import { $$designs, requireDb } from './designs.ts';

import type { Db } from 'mongodb';
import type { Snapshots } from './snapshots.ts';
import type { AgentAuth } from './agent-auth.ts';
import type { createSessions } from './sessions.ts';

export interface ServerContext {
    store: ExperimentStore;
    snapshots?: Snapshots;
    auth?: AgentAuth;
    sessions?: ReturnType<typeof createSessions>;
    events?: (experimentId: string, signal: AbortSignal | undefined, sessionId?: string) => AsyncIterable<ExperimentEvent>;
    /** Native database for designs and chat; absent when persistence is not configured. */
    db?: Db;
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

    if (!result.ok && result.error.cause instanceof StalePreviewError) throw new TRPCError({ code: 'CONFLICT', message: result.error.cause.message });

    if (!result.ok && result.error.cause instanceof NotImplementedError) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: result.error.cause.message });

    if (!result.ok && result.error.cause && 'code' in result.error.cause && result.error.cause.code === 'ENOENT')
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Experiment or snapshot not found' });

    return result;
});

const experiment = z.object({ experimentId: IdentifierZod });

const stored = procedure.input(experiment).use(async ({ ctx, input, next }) => {

    const location = await ctx.snapshots?.open(input.experimentId);

    return next({ ctx: { store: { ...ctx.store, root: location?.root ?? ctx.store.root } } });
});

const artifact = experiment.extend({ artifactId: IdentifierZod });

const session = experiment.extend({ sessionId: IdentifierZod });

export const appRouter = t.router({
    trial: procedure.input(z.object({ id: IdentifierZod })).query(async ({ ctx, input }) => {

        const directory = join(ctx.store.root, input.id);

        if (!(await lstat(directory)).isDirectory()) throw new TRPCError({ code: 'NOT_FOUND' });

        const file = await open(join(directory, 'trial.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

        try {

            const stat = await file.stat();

            if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid recording' });

            return TrialRecordingZod.parse(JSON.parse(await file.readFile('utf8')));
        } finally {

            await file.close();
        }
    }),
    design: {
        create: procedure.input(DesignCreateInputZod).mutation(({ ctx, input }) => $$designs.create({ db: requireDb(ctx), name: input.name })),
        delete: procedure.input(DesignIdInputZod).mutation(({ ctx, input }) => $$designs.delete({ db: requireDb(ctx), designId: input.designId })),
        list: procedure.query(({ ctx }) => $$designs.list({ db: requireDb(ctx) })),
        get: procedure.input(DesignIdInputZod).query(({ ctx, input }) => $$designs.get({ db: requireDb(ctx), designId: input.designId })),
    },
    chat: {
        /** Ordered messages of a design; interrupted runs come back as failed with their partial text. */
        history: procedure.input(DesignIdInputZod).query(({ ctx, input }) => $$chat.history({ ctx, designId: input.designId })),
    },
    experiment: {
        create: procedure.input(ExperimentInputZod).mutation(async ({ ctx, input }) => {

            const result = await $$experiment.create({ ...ctx.store, experimentId: crypto.randomUUID() }, needsTerrain(input.task.requirements) ? input : $$harness.plan(input));

            await ctx.snapshots?.save(result.id);

            return result;
        }),
        get: stored.query(({ ctx, input }) => $$experiment.get({ ...ctx.store, ...input })),
        list: procedure.query(({ ctx }) => ctx.snapshots?.list() ?? $$experiment.list(ctx.store)),
        preview: stored
            .input(experiment.extend({ iterationId: IdentifierZod.optional() }))
            .query(({ ctx, input }) => $$experiment.preview({ ...ctx.store, ...input }, input.iterationId)),
        replay: stored
            .input(experiment.extend({ iterationId: IdentifierZod }))
            .query(({ ctx, input }) => $$experiment.replay({ ...ctx.store, experimentId: input.experimentId }, input.iterationId)),
        simulate: stored
            .input(experiment.extend({ revision: z.uuid() }))
            .mutation(({ ctx, input }) =>
                $$harness.simulate({ ...ctx.store, experimentId: input.experimentId, runtime: null }, { timeStep: 1 / 120, steps: 1200 }, { revision: input.revision }),
            ),
        getIterations: stored.query(({ ctx, input }) => $$experiment.getIterations({ ...ctx.store, ...input })),
    },
    agent: {
        preview: procedure
            .input(session.extend({ revision: z.int().positive() }))
            .query(({ ctx, input }) => ctx.sessions?.preview(input.experimentId, input.sessionId, input.revision) ?? null),
        authStatus: procedure.query(async ({ ctx }) => {

            if (!ctx.auth) {

                return {
                    mode: 'disabled' as const,
                    signedIn: false,
                    providerEnabled: false,
                    cliInstalled: false,
                    ready: false,
                    blocker: {
                        code: 'provider_disabled' as const,
                        title: 'Design agent is disabled',
                        detail: 'The server started without a Grok provider, so chat cannot run.',
                        steps: [
                            'Install the Grok Build CLI if needed: https://docs.grok.com/build/cli/headless-scripting',
                            'export GROK_LOGIN_HOME="$HOME/.local/share/grokbuildhackathon"',
                            'export GROK_BIN="$GROK_LOGIN_HOME/.local/bin/grok"',
                            'export AGENT_PROVIDER=grok EXPERIMENTS_ROOT="$PWD/experiments"',
                            'Restart with: TURBO_UI=stream pnpm dev',
                        ],
                        docsUrl: 'https://docs.grok.com/build/cli/headless-scripting',
                    },
                };
            }

            return ctx.auth.status();
        }),
        login: procedure.mutation(async ({ ctx }) => {

            if (!ctx.auth?.login) throw new NotImplementedError('Grok OAuth login');

            return ctx.auth.login();
        }),
        /** Stores the user message, dispatches one run and returns the stored pair; retries with the same clientMessageId are idempotent. */
        sendMessage: procedure.input(SendMessageInputZod).mutation(({ ctx, input }): Promise<SendMessageResult> => $$chat.send({ ctx, input })),
        cancel: procedure.input(session).mutation(({ ctx, input }) => {

            if (!ctx.sessions) throw new NotImplementedError('Agent cancellation');

            return ctx.sessions.cancel(input.experimentId, input.sessionId);
        }),
        events: procedure.input(experiment.extend({ sessionId: IdentifierZod.optional() })).subscription(async function* ({ ctx, input, signal }): AsyncGenerator<ExperimentEvent> {

            if (!ctx.events) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: new NotImplementedError('Event transport').message });

            for await (const raw of ctx.events(input.experimentId, signal, input.sessionId)) {

                const event = ExperimentEventZod.parse(raw);

                if (event.experimentId !== input.experimentId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Event belongs to another experiment' });
                yield event;
            }
        }),
    },
    artifact: {
        get: stored.input(artifact).query(({ ctx, input }) => $$artifact.get({ ...ctx.store, experimentId: input.experimentId }, input.artifactId)),
        download: procedure.input(artifact).query(async (): Promise<{ url: string }> => {

            throw new NotImplementedError('Artifact download');
        }),
    },
    viewport: {
        submitScreenshot: procedure
            .input(
                session.extend({
                    requestId: z.uuid(),
                    revision: z.int().positive(),
                    png: z.string().max(2000000).base64().nullable(),
                }),
            )
            .mutation(({ ctx, input }) => {

                const image = input.png === null ? null : Buffer.from(input.png, 'base64');

                if (
                    image &&
                    (image.length < 45 ||
                        image.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
                        image.readUInt32BE(16) !== 1024 ||
                        image.readUInt32BE(20) !== 512 ||
                        image.subarray(-8).toString('hex') !== '49454e44ae426082')
                )
                    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Expected a 1024 × 512 PNG' });

                if (!ctx.sessions?.submitScreenshot(input, image)) throw new TRPCError({ code: 'CONFLICT', message: 'Screenshot request expired' });

                return { accepted: true };
            }),
    },
});
export type AppRouter = typeof appRouter;
