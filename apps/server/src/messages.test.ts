import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AgentProvider } from '@repo/agent';
import type { AgentEvent, AgentRequest, ChatMessage, ExperimentEvent } from '@repo/types';

import { $$designs } from './designs.ts';
import { appRouter, createContext } from './index.ts';
import { $$messages } from './messages.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

type Mode = 'complete' | 'fail' | 'hang';

// A provider whose behaviour each test picks; 'hang' waits until cancelled.
function createProvider() {

    const state = { mode: 'complete' as Mode, requests: [] as AgentRequest[], release: Promise.withResolvers<void>() };

    const provider: AgentProvider = {
        async *run(request) {

            state.requests.push(request);
            state.release = Promise.withResolvers<void>();

            const base = () => ({ eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), experimentId: request.experimentId, sessionId: request.sessionId });

            const message = (text: string): AgentEvent => ({ ...base(), type: 'agent.message', message: text });

            if (state.mode === 'complete') {

                yield message('Hello');
                yield { ...base(), type: 'agent.tool.started', callId: 'call-1', tool: 'Write' };
                yield { ...base(), type: 'agent.tool.completed', callId: 'call-1', tool: 'Write', success: true };
                yield message('Done');

                return;
            }

            yield message('partial');

            if (state.mode === 'fail') throw new Error('provider failed');

            await state.release.promise;
        },
        async cancel() {

            state.release.resolve();
        },
    };

    return { provider, state };
}

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('chat on ' + backend.name, () => {

        let database: TestDatabase;

        let root: string;

        beforeEach(async () => {

            database = await backend.open();
            root = await mkdtemp(join(tmpdir(), 'chat-test-'));
        });

        afterEach(async () => {

            await database.close();
            await rm(root, { recursive: true, force: true });
        });

        function setup(mode: Mode = 'complete') {

            const { provider, state } = createProvider();

            state.mode = mode;

            const ctx = { ...createContext(root, provider), db: database.db };

            return { ctx, state, caller: appRouter.createCaller(ctx) };
        }

        async function until(condition: () => boolean) {

            for (let attempt = 0; attempt < 200 && !condition(); attempt++) await Bun.sleep(10);
        }

        async function settled(caller: ReturnType<typeof setup>['caller'], designId: string) {

            for (let attempt = 0; attempt < 200; attempt++) {

                const messages = await caller.chat.history({ designId });

                const reply = messages.at(-1);

                if (reply?.role === 'assistant' && !['pending', 'streaming'].includes(reply.status)) return messages;
                await Bun.sleep(10);
            }

            throw new Error('Run did not finish');
        }

        test('stores the user message, creates and links the experiment, and records the reply from server events', async () => {

            const { caller, state } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            const result = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: ' Design a lever ' });

            expect(result.userMessage).toMatchObject({ role: 'user', content: 'Design a lever', status: 'complete', seq: 1 });
            expect(result.assistantMessage).toMatchObject({ role: 'assistant', content: '', status: 'streaming', sessionId: result.sessionId, seq: 2 });
            expect((await caller.design.get({ designId: design.id })).experimentId).toBe(result.experimentId);
            expect(await caller.experiment.get({ experimentId: result.experimentId })).toMatchObject({
                task: { requirements: 'Design a lever' },
                environment: { objects: [] },
                objectives: [],
            });

            const messages = await settled(caller, design.id);

            expect(state.requests[0]?.message).toBe('Design a lever');

            expect(messages).toHaveLength(2);
            expect(messages[1]).toMatchObject({ content: 'Hello\n\nDone', status: 'complete', tools: [{ callId: 'call-1', tool: 'Write', status: 'complete' }] });
            expect(JSON.stringify(messages)).not.toContain('rawInput');
        });

        test('a second message reuses the experiment and sends recent history', async () => {

            const { caller, state } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            const first = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'one' });

            await settled(caller, design.id);

            const second = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-2', message: 'two' });

            expect(second.experimentId).toBe(first.experimentId);
            expect((await settled(caller, design.id)).map((message) => message.seq)).toEqual([1, 2, 3, 4]);
            expect(state.requests[1]?.message).toBe('Recent conversation:\nuser: one\nassistant: Hello\n\nDone\nCurrent user request: two');
        });

        test('a duplicate submit with the same clientMessageId stores one user message and dispatches once', async () => {

            const { caller, state } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            const input = { designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' };

            const first = await caller.agent.sendMessage(input);

            const retry = await caller.agent.sendMessage(input);

            expect(retry.userMessage.id).toBe(first.userMessage.id);
            expect(retry.assistantMessage.id).toBe(first.assistantMessage.id);
            expect(retry.sessionId).toBe(first.sessionId);

            const messages = await settled(caller, design.id);

            expect(await caller.agent.sendMessage(input)).toMatchObject({ sessionId: first.sessionId, assistantMessage: { status: 'complete' } });
            expect(messages.filter((message) => message.role === 'user')).toHaveLength(1);
            expect(state.requests).toHaveLength(1);
        });

        test('concurrent duplicate submits store one user message', async () => {

            const { caller, state } = setup('hang');

            const design = await caller.design.create({ name: 'Lever' });

            const input = { designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' };

            const results = await Promise.allSettled([caller.agent.sendMessage(input), caller.agent.sendMessage(input)]);

            for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CONFLICT' });

            const sent = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));

            expect(sent.length).toBeGreaterThan(0);
            expect(new Set(sent.map((result) => result.sessionId)).size).toBe(1);
            expect((await caller.chat.history({ designId: design.id })).filter((message: ChatMessage) => message.role === 'user')).toHaveLength(1);
            await until(() => state.requests.length > 0);
            await Bun.sleep(20);
            expect(state.requests).toHaveLength(1);

            const [result] = sent;

            if (result) await caller.agent.cancel({ experimentId: result.experimentId, sessionId: result.sessionId });
            await settled(caller, design.id);
        });

        test('a new message while a run is active is refused before anything is stored', async () => {

            const { caller } = setup('hang');

            const design = await caller.design.create({ name: 'Lever' });

            const first = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'one' });

            await expect(caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-2', message: 'two' })).rejects.toMatchObject({ code: 'CONFLICT' });
            expect(await caller.chat.history({ designId: design.id })).toHaveLength(2);

            await caller.agent.cancel({ experimentId: first.experimentId, sessionId: first.sessionId });
            await settled(caller, design.id);
        });

        test('cancel keeps partial text and a replayed stream does not duplicate it', async () => {

            const { caller, ctx } = setup('hang');

            const design = await caller.design.create({ name: 'Lever' });

            const linked = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-0', message: 'warm up' });

            await caller.agent.cancel({ experimentId: linked.experimentId, sessionId: linked.sessionId });
            await settled(caller, design.id);

            // Watch the relay so the delivered message can be emitted a second time.
            const seen = Promise.withResolvers<ExperimentEvent>();

            const watcher = new AbortController();

            void (async () => {

                for await (const event of ctx.events?.(linked.experimentId, watcher.signal) ?? []) if (event.type === 'agent.message') seen.resolve(event);
            })();

            const result = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' });

            const message = await seen.promise;

            watcher.abort();
            ctx.store.emit?.(message);
            ctx.store.emit?.(message);
            await Bun.sleep(300);
            expect((await caller.chat.history({ designId: design.id })).at(-1)).toMatchObject({ content: 'partial', status: 'streaming' });

            await caller.agent.cancel({ experimentId: result.experimentId, sessionId: result.sessionId });

            expect((await settled(caller, design.id)).at(-1)).toMatchObject({ content: 'partial', status: 'cancelled', sessionId: result.sessionId });
        });

        test('a failed run keeps partial text', async () => {

            const { caller } = setup('fail');

            const design = await caller.design.create({ name: 'Lever' });

            await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' });

            expect((await settled(caller, design.id)).at(-1)).toMatchObject({ content: 'partial', status: 'failed' });
        });

        test('a dispatch failure marks the reply failed, surfaces the error and a retry dispatches again', async () => {

            const { caller, state } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            // The design points at an experiment whose directory does not exist.
            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'gone' });

            const input = { designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' };

            await expect(caller.agent.sendMessage(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect((await caller.chat.history({ designId: design.id })).map((message) => [message.role, message.status])).toEqual([
                ['user', 'complete'],
                ['assistant', 'failed'],
            ]);
            await expect(caller.agent.sendMessage(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect(await caller.chat.history({ designId: design.id })).toHaveLength(2);
            expect(state.requests).toHaveLength(0);
        });

        test('history recovers an interrupted run and keeps its partial text', async () => {

            const { caller } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'lost-experiment' });

            const { message: user } = await $$messages.insertUser({ db: database.db, designId: design.id, clientMessageId: 'client-1', content: 'Design a lever' });

            const reply = await $$messages.insertReply({ db: database.db, designId: design.id, replyToId: user.id });

            if (!reply) throw new Error('Missing reply');
            await $$messages.update({ db: database.db, id: reply.id, patch: { sessionId: 'lost-session', status: 'streaming', content: 'half a' } });

            const [, recovered] = await caller.chat.history({ designId: design.id });

            expect(recovered).toMatchObject({ id: reply.id, content: 'half a', status: 'failed' });
            expect(await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' })).toMatchObject({
                sessionId: 'lost-session',
                assistantMessage: { status: 'failed' },
            });
        });

        test('unknown designs and disabled agents', async () => {

            const disabled = appRouter.createCaller({ ...createContext(root), db: database.db });

            await expect(disabled.agent.sendMessage({ designId: 'missing', clientMessageId: 'c', message: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

            const design = await disabled.design.create({ name: 'Lever' });

            await expect(disabled.agent.sendMessage({ designId: design.id, clientMessageId: 'c', message: 'x' })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
            expect(await disabled.chat.history({ designId: design.id })).toEqual([]);
            await expect(disabled.agent.sendMessage({ designId: design.id, clientMessageId: 'c', message: '  ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        });
    });
}
