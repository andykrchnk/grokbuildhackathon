import { initTRPC, TRPCError } from '@trpc/server';
import { z } from 'zod';

import { StalePreviewError, $$harness, $$experiment, $$environment, $$artifact, $$stressTest, type ExperimentStore } from '@repo/harness';
import {
    IdentifierZod,
    EnvironmentSpecZod,
    MaterialChangeZod,
    ExperimentInputZod,
    ExperimentEventZod,
    DesignCreateInputZod,
    DesignIdInputZod,
    DesignRenameInputZod,
    SendMessageInputZod,
    AddToRunInputZod,
    type AddToRunResult,
    NotImplementedError,
    DesignFormatError,
    type ExperimentEvent,
    type SendMessageResult,
    type Suggestion,
    TalkInputZod,
    type TalkReply,
    StressTestZod,
} from '@repo/types';

import { needsTerrain } from './terrain.ts';
import { $$chat } from './chat.ts';
import { $$designs, requireDb } from './designs.ts';
import { locate } from './locate.ts';

import type { Db } from 'mongodb';
import type { Snapshots } from './snapshots.ts';
import type { AgentAuth } from './agent-auth.ts';
import type { createAssistant } from './assistant.ts';
import type { createSessions } from './sessions.ts';

export interface ServerContext {
    store: ExperimentStore;
    snapshots?: Snapshots;
    auth?: AgentAuth;
    sessions?: ReturnType<typeof createSessions>;
    /** Suggestions, completions and Enhance; absent without a provider. */
    assistant?: ReturnType<typeof createAssistant>;
    events?: (experimentId: string, signal: AbortSignal | undefined, sessionId?: string) => AsyncIterable<ExperimentEvent>;
    /** Native database for designs and chat; absent when persistence is not configured. */
    db?: Db;
    /** Who sent this request; absent without sign-in. */
    user?: string;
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

    if (!result.ok && result.error.cause instanceof DesignFormatError) throw new TRPCError({ code: 'BAD_REQUEST', message: result.error.cause.message });

    if (!result.ok && result.error.cause && 'code' in result.error.cause && result.error.cause.code === 'ENOENT')
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Experiment or snapshot not found' });

    return result;
});

const experiment = z.object({ experimentId: IdentifierZod });

const stored = procedure.input(experiment).use(async ({ ctx, input, next }) => {

    const { root } = await locate(ctx, input.experimentId);

    return next({ ctx: { store: { ...ctx.store, root } } });
});

const artifact = experiment.extend({ artifactId: IdentifierZod });

const session = experiment.extend({ sessionId: IdentifierZod });

export const appRouter = t.router({
    design: {
        create: procedure.input(DesignCreateInputZod).mutation(({ ctx, input }) => $$designs.create({ db: requireDb(ctx), name: input.name })),
        list: procedure.query(({ ctx }) => $$designs.list({ db: requireDb(ctx) })),
        get: procedure.input(DesignIdInputZod).query(({ ctx, input }) => $$designs.get({ db: requireDb(ctx), designId: input.designId })),
        rename: procedure.input(DesignRenameInputZod).mutation(async ({ ctx, input }) => {

            const db = requireDb(ctx);

            $$chat.assertIdle({ ctx, design: await $$designs.get({ db, designId: input.designId }) });

            return $$designs.rename({ db, ...input });
        }),
        /** Takes a design away with its chat and experiment files; `restore` brings them back. */
        remove: procedure.input(DesignIdInputZod).mutation(async ({ ctx, input }): Promise<{ designId: string }> => {

            await $$designs.remove({ db: requireDb(ctx), storage: ctx, designId: input.designId, assertIdle: (design) => $$chat.assertIdle({ ctx, design }) });

            return input;
        }),
        restore: procedure.input(DesignIdInputZod).mutation(({ ctx, input }) => $$designs.restore({ db: requireDb(ctx), storage: ctx, designId: input.designId })),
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
        /** Designs saved without a check, oldest first; `preview`, `simulate` and the export open them by ID. */
        getVersions: stored.query(({ ctx, input }) => $$experiment.getVersions({ ...ctx.store, ...input })),
        /** Gives one part a preset material, a finish or a color; the agent's next run and every simulation use it. */
        setMaterial: procedure.input(experiment.extend({ partId: IdentifierZod, ...MaterialChangeZod.shape })).mutation(async ({ ctx, input }) => {

            if (ctx.sessions?.isActive(input.experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Wait for the current run to finish.' });

            const { experimentId, partId, ...change } = input;

            const workspace = await locate(ctx, experimentId);

            const model = await $$experiment.setMaterial(workspace, partId, change);

            ctx.snapshots?.saveSoon(experimentId, workspace);

            // The change is saved either way; this only moves the project up in the list.
            if (ctx.db) await $$designs.touch({ db: ctx.db, experimentId }).catch(() => undefined);

            return model;
        }),
        /** Builds the test environment from a bounded spec and returns it; every later simulation uses it. */
        setEnvironment: procedure.input(experiment.extend({ spec: EnvironmentSpecZod })).mutation(async ({ ctx, input }) => {

            if (ctx.sessions?.isActive(input.experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Wait for the current run to finish.' });

            const workspace = await locate(ctx, input.experimentId);

            const environment = await $$experiment.setEnvironment(workspace, $$environment.build(input.spec));

            ctx.snapshots?.saveSoon(input.experimentId, workspace);

            return environment;
        }),
    },
    /** How much single parts can take. Tests stand beside the design and never change it, so they also run while the agent works. */
    stress: {
        list: stored.query(({ ctx, input }) => $$stressTest.list({ ...ctx.store, ...input })),
        suggest: stored
            .input(experiment.extend({ partId: IdentifierZod }))
            .query(({ ctx, input: { partId, ...target } }) => $$stressTest.suggest({ ...ctx.store, ...target }, partId)),
        /** Calculates a test and keeps it, in place of the one with the same ID. */
        run: stored.input(experiment.extend({ test: StressTestZod })).mutation(async ({ ctx, input: { test, ...target }, signal }) => {

            const workspace = { ...ctx.store, ...target };

            const result = await $$stressTest.run(workspace, test, { signal });

            ctx.snapshots?.saveSoon(target.experimentId, workspace);

            return result;
        }),
        open: stored
            .input(experiment.extend({ id: IdentifierZod }))
            .query(({ ctx, input: { id, ...target }, signal }) => $$stressTest.open({ ...ctx.store, ...target }, id, { signal })),
        remove: stored.input(experiment.extend({ id: IdentifierZod })).mutation(async ({ ctx, input }) => {

            const workspace = { ...ctx.store, experimentId: input.experimentId };

            await $$stressTest.remove(workspace, input.id);
            ctx.snapshots?.saveSoon(input.experimentId, workspace);

            return { id: input.id };
        }),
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
        /** Models the design agent can run, default first; empty when the provider offers no choice. `teams` tells whether it can bring in specialists, `additions` whether a run reads messages while it works. */
        models: procedure.query(({ ctx }) => ({ models: ctx.sessions?.models ?? [], teams: ctx.sessions?.teams ?? false, additions: ctx.sessions?.additions ?? false })),
        /** Rewrites a draft into a clearer design prompt, one that fits the whole prototype when a design is given. Nothing is stored and no run starts. */
        enhancePrompt: procedure.input(z.object({ text: z.string().trim().min(1).max(4000), designId: IdentifierZod.optional() })).mutation(async ({ ctx, input }) => {

            if (!ctx.sessions) throw new NotImplementedError('Prompt enhancement');

            return { text: ctx.assistant ? await ctx.assistant.enhance({ ctx, ...input }) : await ctx.sessions.enhance(input.text) };
        }),
        /** Next steps for the whole prototype, stored with its latest finished reply; empty when there is nothing to offer. */
        suggest: procedure
            .input(DesignIdInputZod)
            .mutation(async ({ ctx, input }): Promise<{ suggestions: Suggestion[] }> => (await ctx.assistant?.suggest({ ctx, designId: input.designId })) ?? { suggestions: [] }),
        /** Text to append to a draft at the caret; empty when nothing sensible follows. Nothing is stored. */
        complete: procedure
            .input(DesignIdInputZod.extend({ draft: z.string().max(2000) }))
            .mutation(async ({ ctx, input, signal }): Promise<{ completion: string }> => (await ctx.assistant?.complete({ ctx, ...input, signal })) ?? { completion: '' }),
        /** What the team's spokesperson says to what it heard, or about how the run is going. Nothing is stored and no run starts. */
        talk: procedure.input(TalkInputZod).mutation(({ ctx, input, signal }): Promise<TalkReply> => {

            if (!ctx.assistant) throw new NotImplementedError('Voice conversation');

            return ctx.assistant.talk({ ctx, input, signal });
        }),
        /** Stores the user message, dispatches one run and returns the stored pair; retries with the same clientMessageId are idempotent. */
        sendMessage: procedure.input(SendMessageInputZod).mutation(({ ctx, input }): Promise<SendMessageResult> => $$chat.send({ ctx, input })),
        /** Gives the live run a message it reads with its next step. Refused when the run is about to end or there is none: it is then a request of its own. */
        addToRun: procedure.input(AddToRunInputZod).mutation(({ ctx, input }): Promise<AddToRunResult> => $$chat.add({ ctx, input })),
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
});
export type AppRouter = typeof appRouter;
