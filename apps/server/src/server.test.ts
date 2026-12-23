import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, test, expect } from 'bun:test';

import { $$agent, type AgentProvider } from '@repo/agent';
import { $$experiment } from '@repo/harness';
import type { AgentRequest } from '@repo/types';

import { createAgentProvider, readHostedProvider, readServerProvider } from './agent-provider.ts';
import { appRouter, createApp, createContext } from './index.ts';
import { createFakeDb } from './test-db.ts';

const root = await mkdtemp(join(tmpdir(), 'server-test-'));

afterAll(() => rm(root, { recursive: true, force: true }));

const createDemo = () =>
    $$experiment.ensure({ root, experimentId: 'demo' }, { task: { requirements: 'Lift' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

test('health, input rejection, storage and unavailable sessions', async () => {

    expect(await (await createApp(createContext(tmpdir())).request('/health')).json()).toEqual({ status: 'ok' });

    const send = (app: ReturnType<typeof createApp>, designId: string) =>
        app.request('/trpc/agent.sendMessage', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ designId, clientMessageId: 'client-1', message: 'Design' }),
        });

    const withoutStorage = createApp(createContext(tmpdir()));

    expect((await send(withoutStorage, '../bad')).status).toBe(400);
    expect((await send(withoutStorage, 'demo')).status).toBe(503);

    const context = { ...createContext(tmpdir()), db: createFakeDb().db };

    const app = createApp(context);

    expect((await send(app, 'demo')).status).toBe(404);

    const design = await appRouter.createCaller(context).design.create({ name: 'Demo' });

    expect((await send(app, design.id)).status).toBe(501);
});
test('one request cannot carry a batch of calls', async () => {

    const app = createApp({ ...createContext(tmpdir()), db: createFakeDb().db });

    const read = (path: string) => app.request('/trpc/' + path);

    expect((await read('design.list')).status).toBe(200);
    expect((await read('design.list,design.list?batch=1&input=%7B%7D')).status).toBe(400);
});
test('tRPC SSE delivers only events for the subscribed experiment', async () => {

    await createDemo();

    const context = createContext(root);

    const app = createApp(context);

    const controller = new AbortController();

    const response = await app.request('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId: 'demo' })), { signal: controller.signal });

    expect(response.headers.get('content-type')).toContain('text/event-stream');

    if (!response.body) throw new Error('Missing stream');

    const reader = response.body.getReader();

    try {

        const decoder = new TextDecoder();

        async function readEvent() {

            let text = '';

            while (!text.includes('\n\n')) {

                const { done, value } = await reader.read();

                if (done) throw new Error('Stream closed before event');
                text += decoder.decode(value, { stream: true });
            }

            return text;
        }

        expect(await readEvent()).toContain('connected');

        const next = readEvent();

        await Bun.sleep(0);

        for (const experimentId of ['other', 'demo']) {

            context.store.emit?.({ type: 'viewport.focus', eventId: 'request', experimentId, timestamp: new Date().toISOString(), partId: 'arm' });
        }

        const data = await next;

        expect(data).toContain('demo');
        expect(data).not.toContain('other');
    } finally {

        controller.abort();
        await reader.cancel();
    }
});
test('injected agents cannot forward events from another experiment', async () => {

    const agent = $$agent.create({
        async *run(request) {

            yield { type: 'agent.started', eventId: 'test', timestamp: new Date().toISOString(), sessionId: request.sessionId, experimentId: 'other' };
        },
        async cancel() {},
    });

    const events = $$agent.run(agent, {
        experimentId: 'demo',
        sessionId: 'session',
        task: { requirements: 'Raise a load' },
        instructions: 'Use CLI',
        previousIterations: [],
        workspace: '/workspace',
    });

    await expect(events.next()).rejects.toThrow('another session');
});

test('provider configuration validates only the selected adapter', () => {

    expect(createAgentProvider({})).toBeUndefined();
    expect(createAgentProvider({ AGENT_PROVIDER: 'disabled', GROK_BIN: 'relative' })).toBeUndefined();
    expect(() => createAgentProvider({ AGENT_PROVIDER: 'unknown' })).toThrow('AGENT_PROVIDER');

    const config = { AGENT_PROVIDER: 'grok', GROK_BIN: '/bin/grok', XAI_API_KEY: 'fixture' };

    expect(() => createAgentProvider({ ...config, GROK_BIN: 'relative' })).toThrow('GROK_BIN');
    expect(() => createAgentProvider({ ...config, XAI_API_KEY: ' ' })).toThrow('XAI_API_KEY');
    expect(() => createAgentProvider({ ...config, GROK_REASONING_EFFORT: 'invalid' })).toThrow();
    expect(createAgentProvider(config)).toBeDefined();
    expect(createAgentProvider({ AGENT_PROVIDER: 'grok', GROK_BIN: '/bin/grok', GROK_LOGIN_HOME: '/local/grok' })).toBeDefined();
    expect(() => createAgentProvider({ ...config, GROK_LOGIN_HOME: 'relative' })).toThrow('GROK_LOGIN_HOME');
});

test('the settings of the server say what everybody works with and what is wrong with it', async () => {

    const folder = await mkdtemp(join(tmpdir(), 'server-provider-'));

    const executable = join(folder, 'grok');

    try {

        expect(readServerProvider({})).toBeUndefined();
        expect(readServerProvider({ AGENT_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'fixture', CLAUDE_MODEL: 'claude-sonnet-5-6' })).toMatchObject({
            id: 'anthropic',
            model: 'claude-sonnet-5-6',
        });

        const withKey = readServerProvider({ AGENT_PROVIDER: 'grok', GROK_BIN: executable, XAI_API_KEY: 'fixture' })!;

        const withSignIn = readServerProvider({ AGENT_PROVIDER: 'grok', GROK_BIN: executable, GROK_LOGIN_HOME: folder })!;

        expect(withKey.id).toBe('grok-build');
        expect((await withKey.problem!())?.code).toBe('cli_missing');

        await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });

        expect(await withKey.problem!()).toBeUndefined();
        expect((await withSignIn.problem!())?.code).toBe('not_signed_in');
    } finally {

        await rm(folder, { recursive: true, force: true });
    }
});

test('a hosted Grok Build runs as the system user made for it, or the server does not start', async () => {

    const folder = await mkdtemp(join(tmpdir(), 'hosted-provider-'));

    const executable = join(folder, 'grok');

    const user = { uid: 20_000, gid: 20_000 };

    const homes: (string | undefined)[] = [];

    const grok = {
        operatorUser: async (loginHome?: string) => {

            homes.push(loginHome);

            return user;
        },
    };

    const request: AgentRequest = {
        role: 'planner',
        experimentId: 'demo',
        sessionId: 'session',
        workspace: folder,
        task: { requirements: 'Build a box' },
        previousIterations: [],
        instructions: 'Answer.',
    };

    const env = { AGENT_PROVIDER: 'grok', GROK_BIN: executable, XAI_API_KEY: 'fixture' };

    const run = async (provider: AgentProvider) => {

        for await (const _ of provider.run(request));
    };

    try {

        await writeFile(executable, `#!/bin/sh\necho '{"type":"end","stopReason":"end_turn"}'\n`, { mode: 0o700 });

        // Only root can switch the user, so here the switch shows by failing.
        await run(createAgentProvider(env)!);
        await expect(run((await readHostedProvider(env, grok))!.provider)).rejects.toThrow();

        const signedIn = await readHostedProvider({ ...env, GROK_LOGIN_HOME: folder }, grok);

        expect(signedIn!.setup).toEqual({ executable, loginHome: folder, runAs: user });
        expect(homes).toEqual([undefined, folder]);

        // It uses the program that everybody shares, too.
        expect((await readHostedProvider({ ...env, GROK_LOGIN_HOME: folder }, { ...grok, runtime: async () => '/shared' }))!.setup).toMatchObject({ runtime: '/shared' });

        const refused = { operatorUser: () => Promise.reject(new Error('the server does not run as root')) };

        await expect(readHostedProvider(env, refused)).rejects.toThrow('AGENT_PROVIDER=grok does not work on this server: the server does not run as root');
        await expect(readHostedProvider({ ...env, XAI_API_KEY: '' }, refused)).rejects.toThrow('XAI_API_KEY');
        expect(await readHostedProvider({}, refused)).toBeUndefined();
    } finally {

        await rm(folder, { recursive: true, force: true });
    }
});

test('session subscriptions replay only current progress and latest preview, then deliver live events once', async () => {

    await createDemo();

    const context = createContext(root);

    const caller = appRouter.createCaller(context);

    const base = { experimentId: 'demo', sessionId: 'current', timestamp: new Date().toISOString() };

    context.store.emit?.({ ...base, sessionId: 'previous', type: 'agent.message', message: 'past', eventId: 'old' });
    context.store.emit?.({ ...base, type: 'agent.progress', message: 'Planning', eventId: 'planning' });
    context.store.emit?.({ ...base, type: 'agent.preview', revision: 1, eventId: 'draft' });
    context.store.emit?.({ ...base, type: 'agent.preview', revision: 2, eventId: 'validated' });

    const received: string[] = [];

    for await (const event of await caller.agent.events({ experimentId: base.experimentId, sessionId: base.sessionId })) {

        received.push(event.eventId);

        if (event.eventId === 'planning') {

            context.store.emit?.({ ...base, type: 'agent.message', eventId: 'reply', message: 'Ready' });
            context.store.emit?.({ ...base, type: 'agent.completed', eventId: 'done', preview: true });
        }

        if (event.type === 'agent.completed') break;
    }

    expect(received).toEqual(['planning', 'validated', 'reply', 'done']);
});
