import { initTRPC, TRPCError } from '@trpc/server';
import { z } from 'zod';

import { BusyError, StalePreviewError, $$harness, $$experiment, $$environment, $$artifact, $$stressTest, type ExperimentStore } from '@repo/harness';
import {
    IdentifierZod,
    EnvironmentSpecZod,
    MaterialChangeZod,
    ExperimentEventZod,
    DesignCreateInputZod,
    DesignIdInputZod,
    DesignRenameInputZod,
    CliIdZod,
    ProviderIdZod,
    ConnectionInputZod,
    type ConnectionCheck,
    type ConnectionStatus,
    type SignIn,
    SignInCodeZod,
    SendMessageInputZod,
    SaveTeamInputZod,
    type SavedTeam,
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

import { assertReach, type Workspace } from './access.ts';
import { $$chat } from './chat.ts';
import { $$designs, requireDb } from './designs.ts';
import { locate } from './locate.ts';
import { $$savedTeams } from './saved-teams.ts';

import type { Db } from 'mongodb';
import type { Snapshots } from './snapshots.ts';
import type { createAssistant } from './assistant.ts';
import type { Connections } from './connections.ts';
import type { Brief, Places } from './places.ts';
import type { Room } from './room.ts';
import type { createSessions } from './sessions.ts';

export interface ServerContext {
    store: ExperimentStore;
    snapshots?: Snapshots;
    /** Which AI provider each user works with; absent when one provider serves everybody. */
    connections?: Connections;
    sessions?: ReturnType<typeof createSessions>;
    /** Suggestions, completions and Enhance; absent without a provider. */
    assistant?: ReturnType<typeof createAssistant>;
    events?: (experimentId: string, signal: AbortSignal | undefined, sessionId?: string) => AsyncIterable<ExperimentEvent>;
    /** Native database for designs and chat; absent when persistence is not configured. */
    db?: Db;
    /** Who sent this request; absent without sign-in. */
    user?: string;
    /** Whose designs and experiments this request may reach. */
    workspace: Workspace;
    /** Who has what going on. */
    places: Places;
    /** Whether an account may store more. */
    room: Room;
}

const t = initTRPC.context<ServerContext>().create({
    isDev: false,
    errorFormatter({ shape, error }) {

        if (error.code === 'INTERNAL_SERVER_ERROR') return { ...shape, message: 'Server operation failed' };

        return shape;
    },
});

/** Works once there is a place for it. */
async function inPlace<T>({ places, workspace }: ServerContext, kind: Brief, signal: AbortSignal | undefined, work: () => Promise<T>) {

    const leave = await places.takeSoon(workspace, kind, signal);

    try {

        return await work();
    } finally {

        leave();
    }
}

const base = t.procedure.use(async ({ ctx, type, signal, next }) => {

    // A deletion of the account waits until nothing is stored any more.
    const leave = ctx.places.enter(ctx.workspace);

    // An open page keeps its stream for hours, so streams have places of their own.
    const answer = type === 'subscription' ? next() : inPlace(ctx, 'request', signal, next);

    const result = await answer.finally(leave);

    if (!result.ok && result.error.cause instanceof BusyError) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: result.error.cause.message });

    if (!result.ok && result.error.cause instanceof StalePreviewError) throw new TRPCError({ code: 'CONFLICT', message: result.error.cause.message });

    if (!result.ok && result.error.cause instanceof NotImplementedError) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: result.error.cause.message });

    if (!result.ok && result.error.cause instanceof DesignFormatError) throw new TRPCError({ code: 'BAD_REQUEST', message: result.error.cause.message });

    if (!result.ok && result.error.cause && 'code' in result.error.cause && result.error.cause.code === 'ENOENT')
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Experiment or snapshot not found' });

    return result;
});

/** For calls that need no design. One that is named all the same has to be within reach. */
const unbound = base.use(async ({ ctx, getRawInput, next }) => {

    await assertReach(ctx, await getRawInput());

    return next();
});

/** For every other call. One that names neither a design nor an experiment is refused, so a new procedure cannot leave a way open by accident. */
const procedure = base.use(async ({ ctx, getRawInput, next }) => {

    if (!(await assertReach(ctx, await getRawInput()))) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Expected a designId or an experimentId' });

    return next();
});

const experiment = z.object({ experimentId: IdentifierZod });

const stored = procedure.input(experiment).use(async ({ ctx, input, next }) => {

    const { root } = await locate(ctx, input.experimentId);

    return next({ ctx: { store: { ...ctx.store, root } } });
});

// A few whole models at once would hold up everybody else and take all the memory.
const inModelPlace = t.middleware(({ ctx, signal, next }) => inPlace(ctx, 'model', signal, next));

/** For calls that read or send a whole model. */
const wholeModel = procedure.use(inModelPlace);

const storedModel = stored.use(inModelPlace);

const connected = unbound.use(({ ctx, next }) => {

    if (!ctx.connections) throw new NotImplementedError('Choosing an AI provider');

    return next({ ctx: { connections: ctx.connections } });
});

interface AddOptions {
    signal: AbortSignal | undefined;
    comesBack?: boolean;
}

/** One more design in a workspace, when there is room for it. */
function addDesign<T>(ctx: ServerContext, db: Db, add: () => Promise<T>, { signal, comesBack }: AddOptions) {

    return inPlace(ctx, 'create', signal, async () => {

        await ctx.room.assertForDesign({ db, workspace: ctx.workspace }, { comesBack });

        return add();
    });
}

const artifact = experiment.extend({ artifactId: IdentifierZod });

const session = experiment.extend({ sessionId: IdentifierZod });

export const appRouter = t.router({
    design: {
        create: unbound.input(DesignCreateInputZod).mutation(({ ctx, input, signal }) => {

            const target = { db: requireDb(ctx), workspace: ctx.workspace };

            return addDesign(ctx, target.db, () => $$designs.create({ ...target, name: input.name }), { signal });
        }),
        list: unbound.query(({ ctx }) => $$designs.list({ db: requireDb(ctx), workspace: ctx.workspace })),
        get: procedure.input(DesignIdInputZod).query(({ ctx, input }) => $$designs.get({ db: requireDb(ctx), designId: input.designId })),
        rename: procedure.input(DesignRenameInputZod).mutation(async ({ ctx, input }) => {

            const db = requireDb(ctx);

            $$chat.assertIdle({ ctx, design: await $$designs.get({ db, designId: input.designId }) });

            return $$designs.rename({ db, ...input });
        }),
        /** Takes a design away with its chat and experiment files; `restore` brings them back, for an account only until it starts another one. */
        remove: procedure.input(DesignIdInputZod).mutation(async ({ ctx, input, signal }): Promise<{ designId: string }> => {

            const db = requireDb(ctx);

            await inPlace(ctx, 'create', signal, () =>
                $$designs.remove({ db, storage: ctx, designId: input.designId, assertIdle: (design) => $$chat.assertIdle({ ctx, design }) }),
            );

            return input;
        }),
        restore: procedure.input(DesignIdInputZod).mutation(({ ctx, input, signal }) => {

            const db = requireDb(ctx);

            return addDesign(ctx, db, () => $$designs.restore({ db, storage: ctx, designId: input.designId }), { signal, comesBack: true });
        }),
    },
    chat: {
        /** Ordered messages of a design; interrupted runs come back as failed with their partial text. */
        history: procedure.input(DesignIdInputZod).query(({ ctx, input }) => $$chat.history({ ctx, designId: input.designId })),
    },
    experiment: {
        get: stored.query(({ ctx, input }) => $$experiment.get({ ...ctx.store, ...input })),
        preview: storedModel
            .input(experiment.extend({ iterationId: IdentifierZod.optional() }))
            .query(({ ctx, input }) => $$experiment.preview({ ...ctx.store, ...input }, input.iterationId)),
        replay: storedModel
            .input(experiment.extend({ iterationId: IdentifierZod }))
            .query(({ ctx, input }) => $$experiment.replay({ ...ctx.store, experimentId: input.experimentId }, input.iterationId)),
        simulate: stored
            .input(experiment.extend({ revision: z.uuid() }))
            .mutation(({ ctx, input: { experimentId, revision }, signal }) =>
                inPlace(ctx, 'simulation', signal, () =>
                    $$harness.simulate({ ...ctx.store, experimentId, runtime: null, isTeam: ctx.workspace === 'team' }, { timeStep: 1 / 120, steps: 1200 }, { revision }, signal),
                ),
            ),
        getIterations: stored.query(({ ctx, input }) => $$experiment.getIterations({ ...ctx.store, ...input })),
        /** Designs saved without a check, oldest first; `preview`, `simulate` and the export open them by ID. */
        getVersions: stored.query(({ ctx, input }) => $$experiment.getVersions({ ...ctx.store, ...input })),
        /** Gives one part a preset material, a finish or a color; the agent's next run and every simulation use it. */
        setMaterial: wholeModel.input(experiment.extend({ partId: IdentifierZod, ...MaterialChangeZod.shape })).mutation(async ({ ctx, input }) => {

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
        setEnvironment: wholeModel.input(experiment.extend({ spec: EnvironmentSpecZod })).mutation(async ({ ctx, input }) => {

            if (ctx.sessions?.isActive(input.experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Wait for the current run to finish.' });

            const workspace = await locate(ctx, input.experimentId);

            const environment = await $$experiment.setEnvironment(workspace, $$environment.build(input.spec));

            ctx.snapshots?.saveSoon(input.experimentId, workspace);

            return environment;
        }),
    },
    /** How much single parts can take. Tests stand beside the design and never change it, so they also run while the agent works. */
    stress: {
        list: storedModel.query(({ ctx, input }) => $$stressTest.list({ ...ctx.store, ...input })),
        suggest: storedModel
            .input(experiment.extend({ partId: IdentifierZod }))
            .query(({ ctx, input: { partId, ...target } }) => $$stressTest.suggest({ ...ctx.store, ...target }, partId)),
        /** Calculates a test and keeps it, in place of the one with the same ID. */
        run: stored.input(experiment.extend({ test: StressTestZod })).mutation(async ({ ctx, input: { test, ...target }, signal }) => {

            const workspace = { ...ctx.store, ...target };

            const result = await inPlace(ctx, 'stress', signal, () => $$stressTest.run(workspace, test, { signal, isTeam: ctx.workspace === 'team' }));

            ctx.snapshots?.saveSoon(target.experimentId, workspace);

            return result;
        }),
        open: stored
            .input(experiment.extend({ id: IdentifierZod }))
            .query(({ ctx, input: { id, ...target }, signal }) =>
                inPlace(ctx, 'stress', signal, () => $$stressTest.open({ ...ctx.store, ...target }, id, { signal, isTeam: ctx.workspace === 'team' })),
            ),
        remove: stored.input(experiment.extend({ id: IdentifierZod })).mutation(async ({ ctx, input }) => {

            const workspace = { ...ctx.store, experimentId: input.experimentId };

            await $$stressTest.remove(workspace, input.id);
            ctx.snapshots?.saveSoon(input.experimentId, workspace);

            return { id: input.id };
        }),
    },
    /** Which AI provider the design agent of this user works with. No answer ever carries a key. */
    connection: {
        get: connected.query(({ ctx }): Promise<ConnectionStatus> => ctx.connections.status(ctx.user)),
        /** Lists the models an entry can use. Free of charge, stores nothing. */
        check: connected.input(ConnectionInputZod).mutation(({ ctx, input, signal }): Promise<ConnectionCheck> => ctx.connections.check(ctx.user, input, signal)),
        /** Proves an entry with one tiny request and uses it from the next run on. Changes nothing when that fails. */
        save: connected.input(ConnectionInputZod).mutation(({ ctx, input, signal }): Promise<ConnectionCheck> => ctx.connections.save(ctx.user, input, signal)),
        /** Forgets one provider with its key and sign-in, the one in use when none is named. */
        remove: connected
            .input(z.object({ provider: ProviderIdZod.optional() }).optional())
            .mutation(({ ctx, input }): Promise<ConnectionStatus> => ctx.connections.remove(ctx.user, input?.provider)),
        /** Goes back to the provider the server is set up with, for those who may use it. The one in use before stays connected. */
        useServer: connected.mutation(({ ctx }): Promise<ConnectionStatus> => ctx.connections.useServer(ctx.user)),
        /** Starts the sign-in of a command line tool. The status carries its page until it ends. */
        signIn: connected.input(z.object({ provider: CliIdZod })).mutation(({ ctx, input }): Promise<SignIn> => ctx.connections.signIn(ctx.user, input.provider)),
        /** Brings the code that the page of a sign-in ends with, where the tool asks for one. */
        finishSignIn: connected
            .input(z.object({ code: SignInCodeZod }))
            .mutation(({ ctx, input }): Promise<ConnectionStatus> => ctx.connections.finishSignIn(ctx.user, input.code)),
        cancelSignIn: connected.mutation(({ ctx }): Promise<ConnectionStatus> => ctx.connections.cancelSignIn(ctx.user)),
    },
    /** The agents this user keeps for every run with a team. Everybody has their own, also where the designs are shared. */
    team: {
        get: unbound.query(({ ctx }): Promise<SavedTeam> => $$savedTeams.get({ db: requireDb(ctx), user: ctx.user })),
        save: unbound.input(SaveTeamInputZod).mutation(({ ctx, input }): Promise<SavedTeam> => $$savedTeams.save({ db: requireDb(ctx), user: ctx.user, agents: input.agents })),
    },
    agent: {
        preview: wholeModel
            .input(session.extend({ revision: z.int().positive() }))
            .query(({ ctx, input }) => ctx.sessions?.preview(input.experimentId, input.sessionId, input.revision) ?? null),
        /** Models the provider of this user can run, default first; empty when it offers no choice. `teams` tells whether it can bring in specialists, `additions` whether a run reads messages while it works, and `programs` how many of them that are programs on the server fit there at once. */
        models: unbound.query(async ({ ctx }) => ({
            ...((await ctx.sessions?.offers(ctx.user)) ?? { models: [], teams: false, additions: false }),
            // What agents of a team can run on, the provider in use first, which `provider` names.
            ...((await ctx.connections?.crew(ctx.user)) ?? { crew: [] }),
        })),
        /** Rewrites a draft into a clearer design prompt, one that fits the whole prototype when a design is given. Nothing is stored and no run starts. */
        enhancePrompt: unbound.input(z.object({ text: z.string().trim().min(1).max(4000), designId: IdentifierZod.optional() })).mutation(async ({ ctx, input }) => {

            if (!ctx.sessions) throw new NotImplementedError('Prompt enhancement');

            const leave = ctx.places.take(ctx.workspace, 'enhance');

            try {

                return { text: ctx.assistant ? await ctx.assistant.enhance({ ctx, ...input }) : await ctx.sessions.enhance(input.text, ctx.user) };
            } finally {

                leave();
            }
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
        /** Gives the live run a message it reads with its next step. Refused when the run is about to end, belongs to somebody else or there is none: it is then a request of its own. */
        addToRun: procedure.input(AddToRunInputZod).mutation(({ ctx, input }): Promise<AddToRunResult> => $$chat.add({ ctx, input })),
        cancel: procedure.input(session).mutation(({ ctx, input }) => {

            if (!ctx.sessions) throw new NotImplementedError('Agent cancellation');

            return ctx.sessions.cancel(input.experimentId, input.sessionId);
        }),
        events: procedure.input(experiment.extend({ sessionId: IdentifierZod.optional() })).subscription(async function* ({ ctx, input, signal }): AsyncGenerator<ExperimentEvent> {

            if (!ctx.events) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: new NotImplementedError('Event transport').message });

            const leave = ctx.places.take(ctx.workspace, 'stream');

            try {

                for await (const raw of ctx.events(input.experimentId, signal, input.sessionId)) {

                    const event = ExperimentEventZod.parse(raw);

                    if (event.experimentId !== input.experimentId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Event belongs to another experiment' });
                    yield event;
                }
            } finally {

                leave();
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
