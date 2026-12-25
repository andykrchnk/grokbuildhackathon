import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { AgentError, type AgentProvider, type AskInput } from '@repo/agent';
import { $$experiment, type DesignSandbox } from '@repo/harness';
import type { AgentRequest, ExperimentEvent } from '@repo/types';

import { createMemoryStore } from './connection-store.ts';
import { createConnections, type Connections } from './connections.ts';
import { $$designs } from './designs.ts';
import { appRouter, createApp, createContext } from './index.ts';
import { createFakeDb } from './test-db.ts';
import { createFakeApis } from './test-providers.ts';

// Everything a user asks for runs on the provider of that user.

let root: string;

const spies: { mockRestore(): void }[] = [];

beforeEach(async () => {

    root = await mkdtemp(join(tmpdir(), 'user-providers-'));

    for (const method of ['warn', 'error'] as const) spies.push(spyOn(console, method).mockImplementation(() => {}));
});

afterEach(async () => {

    spies.splice(0).forEach((spy) => spy.mockRestore());
    await rm(root, { recursive: true, force: true });
});

/** A provider that notes what it is asked and runs until it is cancelled or told to go on. */
function fakeProvider(name: string, { error, fast = false }: { error?: Error; fast?: boolean } = {}) {

    const runs: AgentRequest[] = [];

    const asked: AskInput[] = [];

    const cancelled: string[] = [];

    const ends = new Map<string, () => void>();

    const provider: AgentProvider = {
        models: [{ id: name + '-model', label: name, detail: '' }],
        quickModel: name + '-quick',
        async *run(request) {

            const base = () => ({ experimentId: request.experimentId, sessionId: request.sessionId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

            // A first message also asks for a sketch. This one draws none.
            if (request.role === 'sketch') return;

            // Every later message is first searched for new targets.
            if (request.role === 'planner' && !error) {

                yield { ...base(), type: 'agent.message', message: '{"changes":[]}' };

                return;
            }

            runs.push(request);

            yield { ...base(), type: 'agent.started' };

            if (error) throw error;

            if (!fast) await new Promise<void>((resolve) => ends.set(request.sessionId, resolve));
            yield { ...base(), type: 'agent.message', message: 'From ' + name };
        },
        async ask(input) {

            asked.push(input);

            if (error) throw error;

            return 'From ' + name;
        },
        async cancel(sessionId) {

            cancelled.push(sessionId);
            ends.get(sessionId)?.();
        },
    };

    return { provider, runs, asked, cancelled, finish: () => ends.forEach((end) => end()) };
}

async function setup(providers: Record<string, AgentProvider | undefined>, sandbox?: DesignSandbox) {

    const connections = { provider: async (user?: string) => providers[user ?? ''], crew: async () => ({ crew: [] }) } as unknown as Connections;

    const context = { ...createContext(root, undefined, sandbox, connections), db: createFakeDb().db };

    const events: ExperimentEvent[] = [];

    const emit = context.store.emit!;

    context.store.emit = (event) => {

        events.push(event);
        emit(event);
    };

    const as = (user: string) => appRouter.createCaller({ ...context, user });

    async function newDesign() {

        const { id: designId } = await $$designs.create({ db: context.db, workspace: 'team', name: 'Lift' });

        const experimentId = crypto.randomUUID();

        await $$designs.reserveExperiment({ db: context.db, designId, experimentId });
        await $$experiment.create(
            { ...context.store, experimentId },
            {
                task: { requirements: 'Lift a load' },
                environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
            },
        );

        return designId;
    }

    const send = (user: string, designId: string, model?: string) =>
        as(user).agent.sendMessage({ designId, clientMessageId: crypto.randomUUID(), message: 'Make it longer', ...(model ? { model } : {}) });

    async function ended(sessionId: string) {

        for (let attempt = 0; attempt < 500; attempt++) {

            const event = events.find(
                (item) => 'sessionId' in item && item.sessionId === sessionId && /completed|failed|cancelled/.test(item.type) && item.type !== 'agent.tool.completed',
            );

            if (event) return event;
            await Bun.sleep(10);
        }

        throw new Error('The run did not end');
    }

    return { as, newDesign, send, ended, providers };
}

async function until(condition: () => boolean) {

    for (let attempt = 0; attempt < 500 && !condition(); attempt++) await Bun.sleep(10);
    expect(condition()).toBe(true);
}

describe('two users with different providers', () => {

    test('run at the same time, each on their own, and share the limits of the server', async () => {

        const [grok, claude] = [fakeProvider('grok'), fakeProvider('claude')];

        const { as, newDesign, send, ended } = await setup({ ana: grok.provider, ben: claude.provider });

        const [first, second] = [await newDesign(), await newDesign()];

        const ana = await send('ana', first, 'grok-model');

        const ben = await send('ben', second, 'claude-model');

        await until(() => grok.runs.length === 1 && claude.runs.length === 1);
        expect(grok.runs[0]).toMatchObject({ sessionId: ana.sessionId, model: 'grok-model' });
        expect(claude.runs[0]).toMatchObject({ sessionId: ben.sessionId, model: 'claude-model' });

        // One design is one conversation, whoever writes.
        await expect(send('ben', first)).rejects.toMatchObject({ code: 'CONFLICT' });
        await send('ana', await newDesign());
        await expect(send('ben', await newDesign())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

        // Ben stops the run of Ana, which has to reach her provider.
        await as('ben').agent.cancel({ experimentId: ana.experimentId, sessionId: ana.sessionId });
        expect((await ended(ana.sessionId)).type).toBe('agent.cancelled');
        expect(grok.cancelled).toContain(ana.sessionId);
        expect(claude.cancelled).toEqual([]);

        grok.finish();
        claude.finish();
        await ended(ben.sessionId);
        expect(claude.runs.every(({ experimentId }) => experimentId === ben.experimentId)).toBe(true);
    });

    test('see their own models, and a model never reaches another provider', async () => {

        const [grok, claude] = [fakeProvider('grok', { fast: true }), fakeProvider('claude', { fast: true })];

        const { as, newDesign, send } = await setup({ ana: grok.provider, ben: claude.provider });

        expect((await as('ana').agent.models()).models.map(({ id }) => id)).toEqual(['grok-model']);
        expect((await as('ben').agent.models()).models.map(({ id }) => id)).toEqual(['claude-model']);
        expect(await as('eve').agent.models()).toEqual({ models: [], teams: false, additions: false, crew: [] });

        await expect(send('ben', await newDesign(), 'grok-model')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        expect(claude.runs).toEqual([]);

        expect(await as('ana').agent.enhancePrompt({ text: 'longer' })).toEqual({ text: 'From grok' });
        expect(await as('ben').agent.enhancePrompt({ text: 'longer' })).toEqual({ text: 'From claude' });
        expect(grok.asked.map(({ model }) => model)).toEqual(['grok-quick']);
        expect(claude.asked.map(({ model }) => model)).toEqual(['claude-quick']);
    });
});

test('only the user who started a run can add to it, because the run works for them', async () => {

    const [ana, ben] = [fakeProvider('ana'), fakeProvider('ben')];

    const read: string[] = [];

    const steerable: AgentProvider = {
        ...ana.provider,
        hostTools: true,
        async *run(request, tools, options) {

            for await (const event of ana.provider.run(request, tools, options)) {

                yield event;
                read.push(options?.inbox?.() ?? '');
            }
        },
    };

    const { as, newDesign, send, ended } = await setup({ ana: steerable, ben: ben.provider }, { compile: () => Promise.reject(new Error('Nothing is built here')) });

    const designId = await newDesign();

    const run = await send('ana', designId);

    await until(() => ana.runs.length === 1);

    const add = (user: string, message: string) => as(user).agent.addToRun({ designId, additionId: crypto.randomUUID(), message });

    expect(await add('ben', 'Build a whole new robot')).toEqual({ accepted: false });
    expect(await add('ana', 'Use steel')).toEqual({ accepted: true });

    ana.finish();
    await until(() => read.join('').includes('Use steel'));
    await as('ana')
        .agent.cancel({ experimentId: run.experimentId, sessionId: run.sessionId })
        .catch(() => {});
    await ended(run.sessionId);
    expect(read.join('')).not.toContain('a whole new robot');
});

test('a run keeps the provider it started with', async () => {

    const [before, after] = [fakeProvider('before'), fakeProvider('after')];

    const { as, newDesign, send, ended, providers } = await setup({ ana: before.provider });

    const run = await send('ana', await newDesign());

    await until(() => before.runs.length === 1);
    providers.ana = after.provider;
    await as('ana').agent.cancel({ experimentId: run.experimentId, sessionId: run.sessionId });
    await ended(run.sessionId);

    expect(before.cancelled).toContain(run.sessionId);
    expect([...after.runs, ...after.cancelled]).toEqual([]);

    const next = await send('ana', await newDesign());

    await until(() => after.runs.length === 1);
    after.finish();
    await ended(next.sessionId);
});

test('without a provider nothing starts, nothing is stored and helpers stay quiet', async () => {

    const { as, newDesign, send } = await setup({});

    const designId = await newDesign();

    const missing = { code: 'PRECONDITION_FAILED', message: 'No AI provider is connected. Choose the AI provider the design agent should use.' };

    await expect(send('ana', designId)).rejects.toMatchObject(missing);
    await expect(as('ana').agent.enhancePrompt({ text: 'longer' })).rejects.toMatchObject(missing);
    await expect(as('ana').agent.talk({ designId, said: 'Hello', language: 'en-US', turns: [] })).rejects.toMatchObject(missing);
    expect(await as('ana').agent.suggest({ designId })).toEqual({ suggestions: [] });
    expect(await as('ana').agent.complete({ designId, draft: 'Make it lon' })).toEqual({ completion: '' });
    expect(await as('ana').chat.history({ designId })).toEqual([]);
});

test('a provider that refuses says why where the user waits for it', async () => {

    const refused = fakeProvider('refused', { error: new AgentError('Your account has no credit left. Add credit, then continue.', 'no_credit') });

    const { as, newDesign, send, ended } = await setup({ ana: refused.provider });

    const designId = await newDesign();

    const reason = { code: 'PRECONDITION_FAILED', message: 'Your account has no credit left. Add credit, then continue.' };

    const { sessionId } = await send('ana', designId);

    expect(await ended(sessionId)).toMatchObject({ type: 'agent.failed', reason: reason.message });
    await expect(as('ana').agent.enhancePrompt({ text: 'longer' })).rejects.toMatchObject(reason);
    await expect(as('ana').agent.talk({ designId, said: 'Hello', language: 'en-US', turns: [] })).rejects.toMatchObject(reason);

    // Help nobody waits for just stays away.
    expect(await as('ana').agent.suggest({ designId })).toEqual({ suggestions: [] });
    expect(await as('ana').agent.complete({ designId, draft: 'Make it lon' })).toEqual({ completion: '' });

    // Without `ask`, enhancing is a short run of the agent.
    const { ask: _, ...withoutAsk } = refused.provider;

    const plain = await setup({ ana: withoutAsk });

    await expect(plain.as('ana').agent.enhancePrompt({ text: 'longer' })).rejects.toMatchObject(reason);
});

test('the key goes in over HTTP and never comes out', async () => {

    const apis = createFakeApis();

    const connections = createConnections({
        place: 'server',
        store: createMemoryStore(),
        grok: { find: async () => ({ problem: { code: 'cli_missing', title: 'Not here', detail: '', steps: [] } }), forget: async () => {} },
        fetch: apis.fetch,
    });

    const app = createApp({ ...createContext(root, undefined, undefined, connections), db: createFakeDb().db }, (request) => ({
        user: request.headers.get('x-user')!,
        workspace: 'team',
    }));

    async function ask(user: string, path: string, input?: unknown) {

        const response = await app.request('/trpc/' + path, {
            headers: { 'x-user': user, 'content-type': 'application/json' },
            ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }),
        });

        const text = await response.text();

        expect(text).not.toContain('good-api.grok.com');
        expect(text).not.toContain('good-api.openai.com');
        expect(text).not.toContain('not-a-good-key');

        return { status: response.status, data: (JSON.parse(text) as { result?: { data: Record<string, unknown> } }).result?.data };
    }

    const input = { provider: 'xai', apiKey: 'good-api.grok.com' };

    expect((await ask('ana', 'connection.get')).data).toMatchObject({ place: 'server', chosen: false });
    expect((await ask('ana', 'connection.check', input)).data).toMatchObject({ ok: true, model: 'grok-4.7' });
    expect((await ask('ana', 'connection.save', { ...input, apiKey: 'not-a-good-key' })).data).toMatchObject({ ok: false, problem: { code: 'key_refused' } });
    expect((await ask('ana', 'connection.save', input)).data).toMatchObject({ ok: true });
    expect((await ask('ana', 'connection.get')).data).toMatchObject({ provider: 'xai', keyEnding: '.com', ready: true });
    expect((await ask('ana', 'agent.models')).data).toMatchObject({ models: [{ id: 'grok-4.7' }] });
    expect((await ask('ben', 'connection.get')).data).toMatchObject({ chosen: false });
    expect((await ask('ben', 'agent.models')).data).toMatchObject({ models: [] });

    // Input that is refused before anybody reads it is not repeated either.
    for (const wrong of [
        { ...input, extra: 'not-a-good-key' },
        { ...input, apiKey: 'not-a-good-key with a space' },
        { ...input, provider: 'not-a-good-key' },
    ])
        expect((await ask('ana', 'connection.save', wrong)).status).toBe(400);

    // One more for the team, which leaves the one in use alone.
    expect((await ask('ana', 'connection.save', { provider: 'openai', apiKey: 'good-api.openai.com', team: true })).data).toMatchObject({ ok: true });
    expect((await ask('ana', 'connection.get')).data).toMatchObject({ provider: 'xai', others: [{ provider: 'openai', source: 'own', ready: true }] });
    expect((await ask('ana', 'agent.models')).data).toMatchObject({
        provider: 'xai',
        models: [{ id: 'grok-4.7' }],
        crew: [{ provider: 'xai', name: 'Grok API' }, { provider: 'openai' }],
    });
    expect((await ask('ben', 'agent.models')).data).toMatchObject({ crew: [] });
    expect((await ask('ana', 'connection.remove', { provider: 'openai' })).data).toMatchObject({ provider: 'xai', others: [] });
    expect((await ask('ana', 'connection.remove', { provider: 'not-a-good-key' })).status).toBe(400);

    expect((await ask('ana', 'connection.cancelSignIn', {})).data).toMatchObject({ provider: 'xai' });
    expect((await ask('ana', 'connection.signIn', { provider: 'grok-build' })).status).toBe(412);
    expect((await ask('ana', 'connection.remove', {})).data).toMatchObject({ chosen: false });
    expect((await ask('ana', 'agent.models')).data).toMatchObject({ models: [] });
});

test('a server without this choice says so', async () => {

    const caller = appRouter.createCaller(createContext(root, fakeProvider('only').provider));

    await expect(caller.connection.get()).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect((await caller.agent.models()).models).toHaveLength(1);
});
