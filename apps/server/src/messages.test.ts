import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AgentProvider } from '@repo/agent';
import type { AgentEvent, AgentRequest, ChatMessage, ExperimentEvent, ProviderId, SendMessageInput } from '@repo/types';

import { CHAT_WRITE_INTERVAL_MS } from './chat.ts';
import { $$designs } from './designs.ts';
import { appRouter, createContext } from './index.ts';
import { $$messages } from './messages.ts';
import { createSessions, type GenerationOptions } from './sessions.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

import type { ServerContext } from './router.ts';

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

        // The stored reply ends a moment before the run lets go of the design.
        async function idle(caller: ReturnType<typeof setup>['caller'], designId: string) {

            const { name } = await caller.design.get({ designId });

            for (let attempt = 0; attempt < 200; attempt++) {

                const free = await caller.design.rename({ designId, name }).then(
                    () => true,
                    () => false,
                );

                if (free) return;
                await Bun.sleep(10);
            }

            throw new Error('Design stayed busy');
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

        test('the agents that the user set up reach the lead while the team is on, and only with models the provider has', async () => {

            const models = [{ id: 'small', label: 'Small', detail: 'Quick' }];

            const ctx = createContext(root, { ...createProvider().provider, models });

            const sessions = ctx.sessions!;

            const started: GenerationOptions[] = [];

            const caller = appRouter.createCaller({
                ...ctx,
                db: database.db,
                sessions: {
                    ...sessions,
                    sendMessage(id, message, options = {}) {

                        started.push(options);

                        return sessions.sendMessage(id, message, options);
                    },
                },
            });

            const { id: designId } = await caller.design.create({ name: 'Lever' });

            const agents = [{ name: 'Frame', role: 'modeler' as const, model: 'small' }];

            const send = (id: string, more: object) => caller.agent.sendMessage({ designId, clientMessageId: id, message: 'Design a lever', ...more });

            await expect(send('client-1', { team: true, agents: [{ ...agents[0], model: 'gone' }] })).rejects.toMatchObject({
                code: 'BAD_REQUEST',
                message: expect.stringContaining('Frame'),
            });
            await expect(send('client-1', { team: true, agents: [...agents, { name: 'frame', role: 'reviewer' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(send('client-1', { team: true, agents: [{ name: 'Lead', role: 'reviewer' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(send('client-1', { team: true, agents: [{ name: 'Boss', role: 'lead' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            expect(await caller.chat.history({ designId })).toHaveLength(0);

            await send('client-1', { team: true, agents });
            await settled(caller, designId);
            expect(started.at(-1)).toMatchObject({ withTeam: true, agents });
            await idle(caller, designId);

            // With the switch off nobody asks for them, so a model that went away does no harm either.
            await send('client-2', { agents: [{ ...agents[0], model: 'gone' }] });
            await settled(caller, designId);
            expect(started).toHaveLength(2);
            expect(started.at(-1)?.agents).toBeUndefined();
        });

        test('agents run on the AI the user chose for them, and only on one that is connected and can build in a team', async () => {

            const models = (id: string) => [{ id, label: id, detail: '' }];

            const lead: AgentProvider = { ...createProvider().provider, hostTools: true, models: models('big') };

            const other: AgentProvider = { ...createProvider().provider, hostTools: true, ownProcess: true, models: models('opus') };

            // Like a connected provider whose user is signed out: it only knows its models.
            const signedOut: AgentProvider = { ...createProvider().provider, models: models('gpt') };

            const filesOnly: AgentProvider = { ...createProvider().provider, ownProcess: true, models: models('codex') };

            const connected: Partial<Record<ProviderId, AgentProvider>> = { 'grok-build': lead, 'claude-code': other, openai: signedOut, codex: filesOnly, google: filesOnly };

            const asked: (string | undefined)[] = [];

            const ctx = createContext(root, lead);

            const sessions = createSessions(ctx.store, async (user, id) => {

                asked.push(user);

                return id ? connected[id] : lead;
            });

            const started: GenerationOptions[] = [];

            const caller = appRouter.createCaller({
                ...ctx,
                user: 'ana',
                db: database.db,
                sessions: {
                    ...sessions,
                    sendMessage(id, message, options = {}) {

                        started.push(options);

                        return sessions.sendMessage(id, message, options);
                    },
                },
            });

            const { id: designId } = await caller.design.create({ name: 'Lever' });

            const send = (id: string, agents: SendMessageInput['agents']) =>
                caller.agent.sendMessage({ designId, clientMessageId: id, message: 'Design a lever', team: true, agents });

            const reviewer = { name: 'Reviewer', role: 'reviewer' as const };

            for (const [agent, message] of [
                [{ provider: 'xai' }, 'The AI of Reviewer is not connected any more. Choose another one in Your team.'],
                // One that never can, and one that cannot in the way it is connected.
                [{ provider: 'codex' }, 'The AI of Reviewer cannot build in a team. Choose another one in Your team.'],
                [{ provider: 'google' }, 'The AI of Reviewer cannot build in a team. Choose another one in Your team.'],
                [{ provider: 'claude-code', model: 'big' }, 'The AI model of Reviewer is not available. Choose another one in Your team.'],
                [{ provider: 'openai', model: 'gone' }, 'The AI model of Reviewer is not available. Choose another one in Your team.'],
                [{ provider: 'grok-build', model: 'opus' }, 'The AI model of Reviewer is not available. Choose another one in Your team.'],
                [{ model: 'opus' }, 'The AI model of Reviewer is not available. Choose another one in Your team.'],
            ] as const)
                await expect(
                    send('client-1', [
                        { name: 'Frame', role: 'modeler' },
                        { ...reviewer, ...agent },
                    ]),
                ).rejects.toMatchObject({ code: 'BAD_REQUEST', message });

            expect(await caller.chat.history({ designId })).toHaveLength(0);
            expect(started).toHaveLength(0);

            const agents = [
                { name: 'Frame', role: 'modeler' as const, provider: 'claude-code' as const, model: 'opus' },
                { name: 'Wheel', role: 'modeler' as const, provider: 'claude-code' as const },
                { name: 'Axle', role: 'modeler' as const, provider: 'grok-build' as const, model: 'big' },
                { name: 'Motor', role: 'mechanism' as const },
                // The run starts, and the AI of the lead does the work of this one.
                { ...reviewer, provider: 'openai' as const, model: 'gpt' },
            ];

            await send('client-1', agents);
            await settled(caller, designId);
            expect(started.at(-1)?.agents).toEqual([{ ...agents[0], ai: other }, { ...agents[1], ai: other }, agents[2], agents[3], { ...agents[4], ai: signedOut }]);
            expect(started.at(-1)?.provider).toBe(lead);
            expect(new Set(asked)).toEqual(new Set(['ana']));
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

        test('a message for the running reply is kept with it and reaches the agent', async () => {

            const heard = Promise.withResolvers<string | undefined>();

            const running = Promise.withResolvers<{ inbox?: () => string | undefined; release: () => void }>();

            const provider: AgentProvider = {
                hostTools: true,
                async *run(request, _tools, options) {

                    const base = { timestamp: new Date().toISOString(), experimentId: request.experimentId, sessionId: request.sessionId };

                    const released = Promise.withResolvers<void>();

                    if (request.role === 'sketch') return;

                    if (request.role === 'planner') {

                        yield {
                            ...base,
                            eventId: crypto.randomUUID(),
                            type: 'agent.message',
                            message: '{"seconds":4,"part":"output","axis":"x","driver":null,"checks":[],"unsupported":[]}',
                        };

                        return;
                    }

                    yield { ...base, eventId: crypto.randomUUID(), type: 'agent.message', message: 'Building.' };
                    running.resolve({ inbox: options?.inbox, release: released.resolve });
                    await released.promise;
                    heard.resolve(options?.inbox?.());
                    yield { ...base, eventId: crypto.randomUUID(), type: 'agent.message', message: 'Steel it is.' };
                },
                async cancel() {},
            };

            const caller = appRouter.createCaller({
                ...createContext(root, provider, {
                    compile: async () => {

                        throw new Error('not needed');
                    },
                }),
                db: database.db,
            });

            const design = await caller.design.create({ name: 'Lever' });

            const wish = { designId: design.id, additionId: 'wish-1', message: 'Use steel' };

            // Nothing runs, so it is an ordinary message.
            expect(await caller.agent.addToRun(wish)).toEqual({ accepted: false });
            await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' });

            const { release } = await running.promise;

            expect(await caller.agent.addToRun(wish)).toEqual({ accepted: true });
            expect(await caller.agent.addToRun(wish)).toEqual({ accepted: true });
            await expect(caller.agent.addToRun({ ...wish, message: ' ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            release();
            expect(await heard.promise).toContain('Use steel');

            const [, reply] = await settled(caller, design.id);

            expect(reply).toMatchObject({ content: 'Building.\n\nSteel it is.', additions: [{ id: 'wish-1', text: 'Use steel', after: 9 }] });
            expect(await caller.agent.addToRun({ ...wish, additionId: 'late' })).toEqual({ accepted: false });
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

        test('of two prompts at the same moment the refused one leaves nothing behind', async () => {

            const { caller } = setup('hang');

            const design = await caller.design.create({ name: 'Lever' });

            const results = await Promise.allSettled(
                ['one', 'two'].map((message) => caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-' + message, message })),
            );

            const [started] = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));

            const [refused] = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));

            expect(refused).toMatchObject({ code: 'CONFLICT' });
            expect((await caller.chat.history({ designId: design.id })).map((message) => message.id)).toEqual([started!.userMessage.id, started!.assistantMessage.id]);

            await caller.agent.cancel({ experimentId: started!.experimentId, sessionId: started!.sessionId });
            await settled(caller, design.id);
        });

        test('a retry after a restart forgets why the first attempt failed', async () => {

            const { caller } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            const input = { designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' };

            // The server stopped between storing the request and starting its run.
            const { message } = await $$messages.insertUser({ db: database.db, designId: design.id, clientMessageId: input.clientMessageId, content: input.message });

            await $$messages.insertReply({ db: database.db, designId: design.id, replyToId: message.id });
            expect((await caller.chat.history({ designId: design.id })).at(-1)).toMatchObject({ status: 'failed', reason: expect.stringContaining('restarted') });

            await caller.agent.sendMessage(input);

            const reply = (await settled(caller, design.id)).at(-1);

            expect(reply).toMatchObject({ status: 'complete' });
            expect(reply?.reason).toBeUndefined();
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
            await Bun.sleep(CHAT_WRITE_INTERVAL_MS + 100);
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

            // The design points at a damaged experiment: its directory exists without its files.
            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'damaged' });
            await mkdir(join(root, 'damaged'));

            const input = { designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' };

            await expect(caller.agent.sendMessage(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect((await caller.chat.history({ designId: design.id })).map((message) => [message.role, message.status])).toEqual([
                ['user', 'complete'],
                ['assistant', 'failed'],
            ]);
            await expect(caller.agent.sendMessage(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect(await caller.chat.history({ designId: design.id })).toHaveLength(2);
            expect(state.requests).toHaveLength(0);
            expect(await readdir(join(root, 'damaged'))).toEqual([]);
        });

        test('a design whose experiment files are missing on this server starts over from its stored conversation', async () => {

            const { caller, state } = setup();

            const design = await caller.design.create({ name: 'Car' });

            const { db } = database;

            const ids = { db, designId: design.id };

            // As found in production: the link and the chat are stored, the files are on another server.
            await $$designs.reserveExperiment({ ...ids, experimentId: 'elsewhere' });

            const { message: brief } = await $$messages.insertUser({ ...ids, clientMessageId: 'client-1', content: 'Design a car' });

            const built = await $$messages.insertReply({ ...ids, replyToId: brief.id });

            const { message: change } = await $$messages.insertUser({ ...ids, clientMessageId: 'client-2', content: 'Make it faster' });

            const undispatched = await $$messages.insertReply({ ...ids, replyToId: change.id });

            if (!built || !undispatched) throw new Error('Missing reply');
            await $$messages.update({ db, id: built.id, patch: { sessionId: 'old-session', status: 'complete', content: 'Built a car' } });
            await $$messages.update({ db, id: undispatched.id, patch: { status: 'failed' } });

            const retried = await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-2', message: 'Make it faster' });

            // The link stays, so a server that still has the files keeps its model.
            expect(retried.experimentId).toBe('elsewhere');
            expect((await caller.design.get({ designId: design.id })).experimentId).toBe('elsewhere');
            expect((await settled(caller, design.id)).map((message) => message.status)).toEqual(['complete', 'complete', 'complete', 'complete']);
            expect((await caller.experiment.get({ experimentId: 'elsewhere' })).task.requirements).toBe('Design a car');
            expect(await readdir(root)).toEqual(['elsewhere']);
            expect(state.requests[0]?.message).toContain('could not be loaded');
            expect(state.requests[0]?.message).toEndWith('Recent conversation:\nuser: Design a car\nassistant: Built a car\nCurrent user request: Make it faster');

            await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-3', message: 'Paint it red' });
            await settled(caller, design.id);
            expect(state.requests[1]?.message).not.toContain('could not be loaded');
        });

        test('history recovers an interrupted run and keeps its partial text', async () => {

            const { caller } = setup();

            const design = await caller.design.create({ name: 'Lever' });

            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'lost-experiment' });

            const { message: user } = await $$messages.insertUser({ db: database.db, designId: design.id, clientMessageId: 'client-1', content: 'Design a lever' });

            const reply = await $$messages.insertReply({ db: database.db, designId: design.id, replyToId: user.id });

            const busy = { name: 'Lead', role: 'lead' as const, task: 'Build a lever', status: 'waiting' as const, parts: [], focus: [], doing: 'Waiting for the team' };

            if (!reply) throw new Error('Missing reply');
            await $$messages.update({ db: database.db, id: reply.id, patch: { sessionId: 'lost-session', status: 'streaming', content: 'half a', team: [busy] } });

            const [, recovered] = await caller.chat.history({ designId: design.id });

            // Nothing was built, so the message must not promise a saved version.
            expect(recovered).toMatchObject({ id: reply.id, content: 'half a', status: 'failed', team: [{ name: 'Lead', status: 'stopped' }] });
            expect(recovered?.reason).toContain('No version was finished yet');
            expect(await caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'Design a lever' })).toMatchObject({
                sessionId: 'lost-session',
                assistantMessage: { status: 'failed' },
            });
        });

        test('removing a design takes its chat and files along, leaves the other design alone and can be undone', async () => {

            const { caller } = setup();

            const [gone, kept] = [await caller.design.create({ name: 'Lever' }), await caller.design.create({ name: 'Crane' })];

            const { experimentId } = await caller.agent.sendMessage({ designId: gone.id, clientMessageId: 'client-1', message: 'Design a lever' });

            const other = await caller.agent.sendMessage({ designId: kept.id, clientMessageId: 'client-1', message: 'Design a crane' });

            const [goneChat, keptChat] = [await settled(caller, gone.id), await settled(caller, kept.id)];

            await idle(caller, gone.id);

            const before = { design: await caller.design.get({ designId: kept.id }), experiment: await caller.experiment.get({ experimentId: other.experimentId }) };

            expect(await caller.design.remove({ designId: gone.id })).toEqual({ designId: gone.id });

            expect((await caller.design.list()).map((design) => design.id)).toEqual([kept.id]);
            await expect(caller.chat.history({ designId: gone.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller.experiment.get({ experimentId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller.agent.sendMessage({ designId: gone.id, clientMessageId: 'client-2', message: 'More' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect((await readdir(root)).sort()).toEqual(['.trash', other.experimentId]);

            expect(await caller.design.get({ designId: kept.id })).toEqual(before.design);
            expect(await caller.chat.history({ designId: kept.id })).toEqual(keptChat);
            expect(await caller.experiment.get({ experimentId: other.experimentId })).toEqual(before.experiment);

            expect(await caller.design.restore({ designId: gone.id })).toMatchObject({ id: gone.id, name: 'Lever', experimentId });
            expect(await caller.chat.history({ designId: gone.id })).toEqual(goneChat);
            expect(await caller.experiment.get({ experimentId })).toMatchObject({ task: { requirements: 'Design a lever' } });
        });

        test('a running design is neither renamed nor removed, while another one is', async () => {

            const { caller } = setup('hang');

            const [running, other] = [await caller.design.create({ name: 'Lever' }), await caller.design.create({ name: 'Crane' })];

            const run = await caller.agent.sendMessage({ designId: running.id, clientMessageId: 'client-1', message: 'one' });

            const refusal = { code: 'CONFLICT', message: 'Wait for the current run to finish.' };

            await expect(caller.design.rename({ designId: running.id, name: 'Other' })).rejects.toMatchObject(refusal);
            await expect(caller.design.remove({ designId: running.id })).rejects.toMatchObject(refusal);
            expect(await caller.design.get({ designId: running.id })).toMatchObject({ name: 'Lever', experimentId: run.experimentId });

            expect(await caller.design.rename({ designId: other.id, name: 'Tower crane' })).toMatchObject({ name: 'Tower crane' });
            await caller.design.remove({ designId: other.id });

            await caller.agent.cancel({ experimentId: run.experimentId, sessionId: run.sessionId });
            await settled(caller, running.id);
            await idle(caller, running.id);
            await caller.design.remove({ designId: running.id });
            expect(await caller.design.list()).toEqual([]);
        });

        test('a prompt and a removal at the same moment never both go through', async () => {

            const outcomes = new Set<string>();

            for (let delay = 0; delay < 60; delay++) {

                const { caller } = setup('hang');

                const design = await caller.design.create({ name: 'Lever' });

                const sending = caller.agent.sendMessage({ designId: design.id, clientMessageId: 'client-1', message: 'one' });

                for (let turn = 0; turn < delay; turn++) await Promise.resolve();

                const [sent, removed] = await Promise.allSettled([sending, caller.design.remove({ designId: design.id })]);

                outcomes.add(sent.status + ' ' + removed.status);

                if (removed.status === 'fulfilled') {

                    expect(sent).toMatchObject({ status: 'rejected', reason: { code: 'NOT_FOUND' } });
                    expect((await readdir(root)).filter((name) => name !== '.trash')).toEqual([]);
                    continue;
                }

                // A refused removal leaves the design in place, whatever became of the prompt.
                expect(removed.reason).toMatchObject({ code: 'CONFLICT' });
                expect(await caller.design.get({ designId: design.id })).toMatchObject({ name: 'Lever' });

                if (sent.status === 'rejected') continue;

                expect(await caller.experiment.get({ experimentId: sent.value.experimentId })).toMatchObject({ id: sent.value.experimentId });
                await caller.agent.cancel({ experimentId: sent.value.experimentId, sessionId: sent.value.sessionId });
                await settled(caller, design.id);
                await rm(join(root, sent.value.experimentId), { recursive: true, force: true });
            }

            expect(outcomes).toContain('fulfilled rejected');
            expect(outcomes).toContain('rejected fulfilled');
        });

        test('a design keeps the link to files that could not be stored, so they never count as the ones of the team', async () => {

            const { ctx } = setup();

            const workspace = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

            const snapshots = { open: async () => ({ root }), save: () => Promise.reject(new Error('Storage is away')) } as unknown as ServerContext['snapshots'];

            const own = appRouter.createCaller({ ...ctx, workspace, snapshots });

            const { id: designId } = await own.design.create({ name: 'Lever' });

            await expect(own.agent.sendMessage({ designId, clientMessageId: 'c', message: 'Secret lever' })).rejects.toThrow('Storage is away');

            const [experimentId] = await readdir(root);

            expect((await own.design.get({ designId })).experimentId).toBe(experimentId);
            await expect(appRouter.createCaller(ctx).experiment.get({ experimentId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        });

        test('erasing the chat of a design leaves the other chats', async () => {

            const { caller } = setup();

            const [first, second] = [await caller.design.create({ name: 'Lever' }), await caller.design.create({ name: 'Crane' })];

            for (const { id: designId } of [first, second]) {

                await caller.agent.sendMessage({ designId, clientMessageId: 'c', message: 'Longer' });
                await settled(caller, designId);
            }

            await $$messages.eraseOf({ db: database.db, designId: first.id });

            expect(await caller.chat.history({ designId: first.id })).toEqual([]);
            expect(await caller.chat.history({ designId: second.id })).toHaveLength(2);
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

describe('replies stored by another version of the server', () => {

    const at = new Date('2026-12-21T10:00:00.000Z');

    const stored = { id: 'm1', designId: 'd1', role: 'assistant' as const, content: 'Hello', seq: 2, status: 'complete' as const, tools: [], createdAt: at, updatedAt: at };

    const entry = { id: 'call-1', at: at.toISOString(), kind: 'tool' as const, text: 'Write' };

    test('open without the fields that came later', () => {

        expect($$messages.toChatMessage(stored)).toEqual({ ...stored, createdAt: at.toISOString(), updatedAt: at.toISOString() });
    });

    test('keep readable entries and leave out the rest', () => {

        const document = {
            ...stored,
            // The database keeps an undefined field as null.
            activity: [
                { ...entry, actor: null },
                { ...entry, id: 'call-2', kind: 'unknown' },
            ],
            team: [{ name: 'Lead', role: 'lead', task: '', status: 'done', parts: [], focus: [], doing: null }, null],
            suggestions: [{ kind: 'unknown', title: 'Later', prompt: 'Later' }],
        };

        const message = $$messages.toChatMessage(document as unknown as Parameters<typeof $$messages.toChatMessage>[0]);

        expect(message.activity).toEqual([entry]);
        expect(message.team).toEqual([{ name: 'Lead', role: 'lead', task: '', status: 'done', parts: [], focus: [] }]);
        expect(message.suggestions).toEqual([]);
    });
});
