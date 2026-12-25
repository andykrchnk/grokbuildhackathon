import { TRPCError } from '@trpc/server';

import { $$experiment, $$harness } from '@repo/harness';
import {
    ExperimentEventZod,
    NotImplementedError,
    endTeam,
    type AddToRunInput,
    type AddToRunResult,
    type ChatMessage,
    type DesignRecord,
    type ExperimentEvent,
    type ExperimentInput,
    type SendMessageInput,
    type SendMessageResult,
} from '@repo/types';

import { needsTerrain } from './terrain.ts';
import { composePrompt, createRunState, decideSend, isFinished, isInterrupted, reduceRunEvent } from './chat-run.ts';
import { $$designs, requireDb } from './designs.ts';
import { locate } from './locate.ts';
import { $$messages, type MessageDocument } from './messages.ts';

import type { Db } from 'mongodb';
import type { ServerContext } from './router.ts';

// Server-stored chat. The user message is stored before dispatch; only the
// server's own run events write assistant output.

/** Minimum time between intermediate assistant writes; open pages follow the live events, and the final write is immediate. */
export const CHAT_WRITE_INTERVAL_MS = 500;

const INTERRUPTED = 'The server restarted during this run.';

// Assistant messages a request or recorder in this process is still writing, with the design
// each belongs to, keyed by the context's experiment store so each server instance is separate.
const liveByStore = new WeakMap<object, Map<string, string>>();

function liveReplies({ ctx }: { ctx: ServerContext }) {

    let live = liveByStore.get(ctx.store);

    if (!live) {

        live = new Map();
        liveByStore.set(ctx.store, live);
    }

    return live;
}

/** Refuses a change to a design while a prompt of it is being sent or answered. */
function assertIdle({ ctx, design }: { ctx: ServerContext; design: DesignRecord }) {

    const sending = [...liveReplies({ ctx }).values()].includes(design.id);

    if (sending || (design.experimentId && ctx.sessions?.isActive(design.experimentId))) throw new TRPCError({ code: 'CONFLICT', message: 'Wait for the current run to finish.' });
}

function busy(): never {

    throw new TRPCError({ code: 'CONFLICT', message: 'This message is still being sent. Try again shortly.' });
}

/** Creates an experiment and links it to a design that has none; null when the design already has one. */
async function createLinkedExperiment({ ctx, db, designId, input }: { ctx: ServerContext; db: Db; designId: string; input: ExperimentInput }): Promise<string | null> {

    const experimentId = crypto.randomUUID();

    // Reserve the link first so no experiment is left without a design.
    if (!(await $$designs.reserveExperiment({ db, designId, experimentId }))) return null;

    try {

        // A concurrent send may already have created the files for the reserved link.
        await $$experiment.ensure({ ...ctx.store, experimentId }, input);
    } catch (error) {

        await $$designs.releaseExperiment({ db, designId, experimentId }).catch(() => undefined);
        throw error;
    }

    // From here on there are files, so the link stays even when this fails: without a design they would
    // count as the team's, and nobody would find them to erase them with the account.
    await ctx.snapshots?.save(experimentId);

    return experimentId;
}

/** The brief of a first message. Its targets are only the ones the message states outright. */
function briefFromPrompt(requirements: string): ExperimentInput {

    const input = { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] };

    // A distance and a deadline are targets already. A course is generated when the run starts.
    return needsTerrain(requirements) ? input : $$harness.plan(input);
}

function recordRun({ ctx, db, experimentId, messageId, intervalMs }: { ctx: ServerContext; db: Db; experimentId: string; messageId: string; intervalMs: number }) {

    const events = ctx.events;

    if (!events) return undefined;

    const controller = new AbortController();

    const buffered: ExperimentEvent[] = [];

    let sessionId: string | undefined;

    let state = createRunState();

    let timer: ReturnType<typeof setTimeout> | undefined;

    let writes = Promise.resolve();

    async function iterationIndex(iterationId: string | undefined) {

        if (!iterationId) return undefined;

        const iterations = await locate(ctx, experimentId)
            .then($$experiment.getIterations)
            .catch(() => []);

        const index = iterations.findIndex((iteration) => iteration.id === iterationId);

        return index >= 0 ? index : undefined;
    }

    function write(final: boolean) {

        const snapshot = state;

        writes = writes
            .then(async () => {

                const patch = {
                    content: snapshot.content,
                    tools: snapshot.tools,
                    activity: [...snapshot.activity],
                    ...(snapshot.team.length ? { team: [...snapshot.team] } : {}),
                    ...(snapshot.additions.length ? { additions: [...snapshot.additions] } : {}),
                };

                if (final) {

                    await $$messages.update({
                        db,
                        id: messageId,
                        patch: {
                            ...patch,
                            status: snapshot.status,
                            reason: snapshot.reason,
                            finishedAt: new Date(),
                            iterationIndex: await iterationIndex(snapshot.iterationId),
                        },
                    });
                    await $$designs.touch({ db, experimentId });
                } else await $$messages.update({ db, id: messageId, patch, onlyOpen: true });
            })
            .catch((error: unknown) => console.error('Could not store the assistant message', error instanceof Error ? error.name : 'unknown error'));
    }

    function apply(event: ExperimentEvent) {

        if (!sessionId || event.type === 'agent.motion' || event.type === 'agent.sketch' || event.type === 'agent.review') return;

        const next = reduceRunEvent({ state, event, sessionId });

        if (next === state) return;

        const changed =
            next.content !== state.content ||
            next.tools !== state.tools ||
            next.activity !== state.activity ||
            next.team !== state.team ||
            next.additions !== state.additions ||
            next.status !== state.status ||
            next.iterationId !== state.iterationId;

        state = next;

        if (isFinished(state.status)) {

            clearTimeout(timer);
            timer = undefined;
            write(true);
            controller.abort();

            return;
        }

        if (changed && !timer)
            timer = setTimeout(() => {

                timer = undefined;
                write(false);
            }, intervalMs);
    }

    // Subscribes synchronously, before dispatch, so no early event is missed.
    const done = (async () => {

        try {

            for await (const raw of events(experimentId, controller.signal)) {

                const parsed = ExperimentEventZod.safeParse(raw);

                if (!parsed.success || parsed.data.experimentId !== experimentId) continue;

                if (sessionId) apply(parsed.data);
                else buffered.push(parsed.data);

                if (controller.signal.aborted) break;
            }
        } catch (error) {

            if (!controller.signal.aborted) console.error('Chat recorder stopped', error instanceof Error ? error.name : 'unknown error');
        } finally {

            clearTimeout(timer);
            await writes;
        }
    })();

    return {
        start(id: string) {

            sessionId = id;

            for (const event of buffered.splice(0)) apply(event);
        },
        stop: () => controller.abort(),
        done,
    };
}

interface SendOptions {
    ctx: ServerContext;
    input: SendMessageInput;
    intervalMs?: number;
}

async function send(options: SendOptions): Promise<SendMessageResult> {

    const { ctx } = options;

    const target = { db: requireDb(ctx), workspace: ctx.workspace };

    let leave: (() => void) | undefined;

    /** Makes sure that a run may start, and holds its place. */
    async function reserve() {

        await ctx.room.assertForRun(target);
        leave ??= ctx.places.take(ctx.workspace, 'run');
    }

    let isRunning = false;

    try {

        return await dispatch({
            ...options,
            reserve,
            onStart() {

                isRunning = true;
                ctx.places.countRun(ctx.workspace);
            },
            onEnd: () => leave?.(),
        });
    } finally {

        // The run gives the place back itself, once it has ended.
        if (!isRunning) leave?.();
    }
}

interface DispatchOptions extends SendOptions {
    /** Refuses when no run may start now. */
    reserve: () => Promise<void>;
    onStart: () => void;
    onEnd: () => void;
}

async function dispatch({ ctx, input, intervalMs = CHAT_WRITE_INTERVAL_MS, reserve, onStart, onEnd }: DispatchOptions): Promise<SendMessageResult> {

    const db = requireDb(ctx);

    const design = await $$designs.get({ db, designId: input.designId });

    const sessions = ctx.sessions;

    if (!sessions) throw new NotImplementedError('Agent session creation');

    // The run gets this very provider, so the model below cannot meet another one.
    const provider = await sessions.provider(ctx.user);

    const isOffered = (id: string) => Boolean(provider.models?.some((model) => model.id === id));

    if (input.model && !isOffered(input.model)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This AI model is not available.' });

    const agents = input.team ? input.agents : undefined;

    const stranded = agents?.find((agent) => agent.model && !isOffered(agent.model));

    if (stranded) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The AI model of ' + stranded.name + ' is not available. Choose another one in Your team.' });

    // A run that ended with an earlier server would otherwise answer a retry as if it still went on.
    await settle({ ctx, db, design });

    const known = await $$messages.findUser({ db, designId: design.id, clientMessageId: input.clientMessageId });

    // Refuse a new message while the design runs, before storing anything.
    if (!known && design.experimentId && sessions.isActive(design.experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Experiment already has an active session' });

    if (!known && sessions.isFull(provider)) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'The assistant is working on other designs. Try again in a few minutes.' });

    if (!known) await reserve();

    const user = known ?? (await $$messages.insertUser({ db, designId: design.id, clientMessageId: input.clientMessageId, content: input.message })).message;

    const live = liveReplies({ ctx });

    const existing = await $$messages.findReply({ db, designId: design.id, replyToId: user.id });

    const decision = decideSend({ reply: existing, live: existing ? live.has(existing.id) : false });

    let reply: MessageDocument | null;

    switch (decision.type) {
        case 'replay': {

            const experimentId = design.experimentId;

            if (!existing?.sessionId || !experimentId) return busy();

            return { experimentId, sessionId: existing.sessionId, userMessage: $$messages.toChatMessage(user), assistantMessage: $$messages.toChatMessage(existing) };
        }

        case 'busy':
            return busy();
        case 'reply':
            if (known) await reserve();
            reply = await $$messages.insertReply({ db, designId: design.id, replyToId: user.id });
            break;
        case 'claim':
            if (known) await reserve();
            reply = existing && (await $$messages.claimReply({ db, reply: existing }));
            break;
    }

    if (!reply) return busy();

    const replyId = reply.id;

    live.set(replyId, design.id);

    try {

        // From here on the design cannot be removed. It may have been a moment ago.
        const { experimentId: linked } = await $$designs.get({ db, designId: design.id });

        const experimentId =
            linked ??
            (await createLinkedExperiment({ ctx, db, designId: design.id, input: briefFromPrompt(user.content) })) ??
            (await $$designs.get({ db, designId: design.id })).experimentId;

        if (!experimentId) return busy();

        const history = (await $$messages.list({ db, designId: design.id })).filter((message) => message.seq < user.seq);

        // Servers share the database, and the experiment files too once they were stored there. When neither
        // this server nor the database has them, start over from the original brief under the same ID:
        // relinking would detach the design from its model on the server that still has it.
        const brief = history.find((message) => message.role === 'user') ?? user;

        const workspace = await locate(ctx, experimentId);

        const restarted = await $$experiment.ensure(workspace, briefFromPrompt(brief.content));

        const modelName = await $$experiment.preview(workspace).then(
            (preview) => preview.assembly.name,
            () => undefined,
        );

        const recorder = recordRun({ ctx, db, experimentId, messageId: replyId, intervalMs });

        let sessionId: string;

        try {

            // Live part sketches make the agent start writing at once; without the build-and-evaluate
            // loop it never builds a model. Only a first design is sketched ahead of the designer.
            ({ sessionId } = await sessions.sendMessage(experimentId, composePrompt({ history, text: user.content, modelName, restarted }), {
                provider,
                user: ctx.user,
                isTeam: ctx.workspace === 'team',
                visualReview: true,
                autoEvaluate: true,
                live: true,
                quickSketch: user.seq === 1 && !modelName,
                model: input.model,
                withTeam: input.team,
                agents,
                request: user.content,
                onEnd,
                whyFull: () => ctx.room.whyFull({ db, workspace: ctx.workspace }),
            }));
            onStart();
        } catch (error) {

            recorder?.stop();
            throw error;
        }

        const stored = await $$messages.update({ db, id: replyId, patch: { sessionId, status: 'streaming' } }).catch((error: unknown) => {

            recorder?.stop();
            throw error;
        });

        // The run is on its way; the name arrives a moment later.
        if (design.unnamed) void ctx.assistant?.name({ ctx, designId: design.id, prompt: user.content });

        if (recorder) {

            recorder.start(sessionId);
            void recorder.done.finally(() => live.delete(replyId));
        } else live.delete(replyId);

        return {
            experimentId,
            sessionId,
            userMessage: $$messages.toChatMessage(user),
            assistantMessage: $$messages.toChatMessage(stored ?? { ...reply, sessionId, status: 'streaming' }),
        };
    } catch (error) {

        live.delete(replyId);

        // Another prompt was a moment faster. Nothing started, so nothing stays in the chat.
        const refused = !known && error instanceof TRPCError && (error.code === 'CONFLICT' || error.code === 'TOO_MANY_REQUESTS');

        await (refused ? $$messages.withdraw({ db, ids: [user.id, replyId] }) : $$messages.update({ db, id: replyId, patch: { status: 'failed' }, onlyOpen: true })).catch(
            () => undefined,
        );
        throw error;
    }
}

/** Gives the live run what its user just wrote. The run's own events store it with the reply. For anybody else it is a request of its own. */
async function add({ ctx, input }: { ctx: ServerContext; input: AddToRunInput }): Promise<AddToRunResult> {

    const { experimentId } = await $$designs.get({ db: requireDb(ctx), designId: input.designId });

    return { accepted: Boolean(experimentId && ctx.sessions?.add(experimentId, { id: input.additionId, text: input.message }, ctx.user)) };
}

/** Ordered messages of a design; interrupted runs are marked failed first so the UI never stays busy. */
async function history({ ctx, designId }: { ctx: ServerContext; designId: string }): Promise<ChatMessage[]> {

    const db = requireDb(ctx);

    return (await settle({ ctx, db, design: await $$designs.get({ db, designId }) })).map($$messages.toChatMessage);
}

/** Marks runs that ended with an earlier server as failed and returns all messages. */
async function settle({ ctx, db, design }: { ctx: ServerContext; db: Db; design: DesignRecord }): Promise<MessageDocument[]> {

    const live = liveReplies({ ctx });

    const documents = await $$messages.list({ db, designId: design.id });

    return Promise.all(
        documents.map(async (document) => {

            const running = live.has(document.id) || Boolean(document.sessionId && design.experimentId && ctx.sessions?.isActive(design.experimentId, document.sessionId));

            if (!isInterrupted({ message: document, live: running })) return document;

            const saved =
                Boolean(design.experimentId) &&
                (await locate(ctx, design.experimentId!)
                    .then((workspace) => $$experiment.preview(workspace))
                    .then(
                        () => true,
                        () => false,
                    ));

            const reason =
                INTERRUPTED + (saved ? ' The last saved version is still here, so you can continue from it.' : ' No version was finished yet, so send your request again.');

            const team = document.team && endTeam(document.team, 'stopped');

            // Partial content stays; only the status changes, and only if still open.
            const recovered =
                (await $$messages.update({ db, id: document.id, patch: { status: 'failed', reason, ...(team && { team }), finishedAt: new Date() }, onlyOpen: true })) ??
                (await $$messages.get({ db, id: document.id }));

            return recovered ?? { ...document, status: 'failed' };
        }),
    );
}

export const $$chat = { send, add, history, assertIdle } as const;
