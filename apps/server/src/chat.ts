import { TRPCError } from '@trpc/server';

import { $$experiment, $$harness } from '@repo/harness';
import {
    ExperimentEventZod,
    NotImplementedError,
    type ChatMessage,
    type Experiment,
    type ExperimentEvent,
    type ExperimentInput,
    type SendMessageInput,
    type SendMessageResult,
} from '@repo/types';

import { needsTerrain } from './terrain.ts';
import { composePrompt, createRunState, decideSend, isFinished, isInterrupted, reduceRunEvent } from './chat-run.ts';
import { $$designs, requireDb } from './designs.ts';
import { $$messages, type MessageDocument } from './messages.ts';

import type { Db } from 'mongodb';
import type { ServerContext } from './router.ts';

// Server-stored chat. The user message is stored before dispatch; only the
// server's own run events write assistant output.

/** Minimum time between intermediate assistant writes; the final write is immediate. */
export const CHAT_WRITE_INTERVAL_MS = 250;

// Assistant messages a request or recorder in this process is still writing,
// keyed by the context's experiment store so each server instance is separate.
const liveByStore = new WeakMap<object, Set<string>>();

function liveReplies({ ctx }: { ctx: ServerContext }) {

    let live = liveByStore.get(ctx.store);

    if (!live) {

        live = new Set();
        liveByStore.set(ctx.store, live);
    }

    return live;
}

function busy(): never {

    throw new TRPCError({ code: 'CONFLICT', message: 'This message is still being sent. Try again shortly.' });
}

/** Creates an experiment and links it to a design that has none; null when the design already has one. */
async function createLinkedExperiment({ ctx, db, designId, input }: { ctx: ServerContext; db: Db; designId: string; input: ExperimentInput }): Promise<Experiment | null> {

    const experimentId = crypto.randomUUID();

    // Reserve the link first so no experiment is left without a design.
    const reservation = { db, designId, experimentId, requirements: input.task.requirements };

    if (!(await $$designs.reserveExperiment(reservation))) return null;

    try {

        const created = await $$experiment.create({ ...ctx.store, experimentId }, needsTerrain(input.task.requirements) ? input : $$harness.plan(input));

        await ctx.snapshots?.save(experimentId);

        return created;
    } catch (error) {

        await $$designs.releaseExperiment({ db, designId, experimentId }).catch(() => undefined);
        throw error;
    }
}

/** The brief the web client used for a first message: no environment objects and no objectives. */
function briefFromPrompt(requirements: string): ExperimentInput {

    return { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] };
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

        const iterations = await $$experiment.getIterations({ ...ctx.store, ...(await ctx.snapshots?.open(experimentId)), experimentId }).catch(() => []);

        const index = iterations.findIndex((iteration) => iteration.id === iterationId);

        return index >= 0 ? index : undefined;
    }

    function write(final: boolean) {

        const snapshot = state;

        writes = writes
            .then(async () => {

                const patch = { content: snapshot.content, tools: snapshot.tools };

                if (final) await $$messages.update({ db, id: messageId, patch: { ...patch, status: snapshot.status, iterationIndex: await iterationIndex(snapshot.iterationId) } });
                else await $$messages.update({ db, id: messageId, patch, onlyOpen: true });
            })
            .catch((error: unknown) => console.error('Could not store the assistant message', error));
    }

    function apply(event: ExperimentEvent) {

        if (!sessionId || event.type === 'agent.motion' || event.type === 'agent.sketch') return;

        const next = reduceRunEvent({ state, event, sessionId });

        if (next === state) return;

        const changed = next.content !== state.content || next.tools !== state.tools || next.status !== state.status || next.iterationId !== state.iterationId;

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

            if (!controller.signal.aborted) console.error('Chat recorder stopped', error);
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

async function send({ ctx, input, intervalMs = CHAT_WRITE_INTERVAL_MS }: { ctx: ServerContext; input: SendMessageInput; intervalMs?: number }): Promise<SendMessageResult> {

    const db = requireDb(ctx);

    const design = await $$designs.get({ db, designId: input.designId });

    const sessions = ctx.sessions;

    if (!sessions) throw new NotImplementedError('Agent session creation');

    const known = await $$messages.findUser({ db, designId: design.id, clientMessageId: input.clientMessageId });

    // Refuse a new message while the design runs, before storing anything.
    if (!known && design.experimentId && sessions.isActive(design.experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Experiment already has an active session' });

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
            reply = await $$messages.insertReply({ db, designId: design.id, replyToId: user.id });
            break;
        case 'claim':
            reply = existing && (await $$messages.claimReply({ db, reply: existing }));
            break;
    }

    if (!reply) return busy();

    const replyId = reply.id;

    live.add(replyId);

    try {

        const experimentId =
            design.experimentId ??
            (await createLinkedExperiment({ ctx, db, designId: design.id, input: briefFromPrompt(user.content) }))?.id ??
            (await $$designs.get({ db, designId: design.id })).experimentId;

        if (!experimentId) return busy();

        const history = (await $$messages.list({ db, designId: design.id })).filter((message) => message.seq < user.seq);

        const modelName = await $$experiment.preview({ ...ctx.store, ...(await ctx.snapshots?.open(experimentId)), experimentId }).then(
            (preview) => preview.assembly.name,
            () => undefined,
        );

        const recorder = recordRun({ ctx, db, experimentId, messageId: replyId, intervalMs });

        let sessionId: string;

        try {

            ({ sessionId } = await sessions.sendMessage(experimentId, composePrompt({ history, text: user.content, modelName }), {
                visualReview: true,
                autoEvaluate: true,
                live: true,
                quickSketch: user.seq === 1 && !modelName,
            }));
        } catch (error) {

            recorder?.stop();
            throw error;
        }

        const stored = await $$messages.update({ db, id: replyId, patch: { sessionId, status: 'streaming' } }).catch((error: unknown) => {

            recorder?.stop();
            throw error;
        });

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
        await $$messages.update({ db, id: replyId, patch: { status: 'failed' }, onlyOpen: true }).catch(() => undefined);
        throw error;
    }
}

/** Ordered messages of a design; interrupted runs are marked failed first so the UI never stays busy. */
async function history({ ctx, designId }: { ctx: ServerContext; designId: string }): Promise<ChatMessage[]> {

    const db = requireDb(ctx);

    const design = await $$designs.get({ db, designId });

    const live = liveReplies({ ctx });

    const documents = await $$messages.list({ db, designId: design.id });

    return Promise.all(
        documents.map(async (document) => {

            const running = live.has(document.id) || Boolean(document.sessionId && design.experimentId && ctx.sessions?.isActive(design.experimentId, document.sessionId));

            if (!isInterrupted({ message: document, live: running })) return $$messages.toChatMessage(document);

            // Partial content stays; only the status changes, and only if still open.
            const recovered = (await $$messages.update({ db, id: document.id, patch: { status: 'failed' }, onlyOpen: true })) ?? (await $$messages.get({ db, id: document.id }));

            return $$messages.toChatMessage(recovered ?? { ...document, status: 'failed' });
        }),
    );
}

export const $$chat = { send, history } as const;
