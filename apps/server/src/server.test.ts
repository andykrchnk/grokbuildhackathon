import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test, expect } from 'bun:test';

import { $$agent } from '@repo/agent';

import { createAgentAuth } from './agent-auth.ts';
import { createAgentProvider } from './agent-provider.ts';
import { appRouter, createApp, createContext } from './index.ts';
import { createFakeDb } from './test-db.ts';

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

    const context = createContext(tmpdir());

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

    expect(() => createAgentProvider({ ...config, GROK_BIN: 'relative' })).toThrow('absolute');
    expect(() => createAgentProvider({ ...config, XAI_API_KEY: ' ' })).toThrow('XAI_API_KEY');
    expect(() => createAgentProvider({ ...config, GROK_REASONING_EFFORT: 'invalid' })).toThrow();
    expect(createAgentProvider(config)).toBeDefined();
    expect(createAgentProvider({ AGENT_PROVIDER: 'grok', GROK_BIN: '/bin/grok', GROK_LOGIN_HOME: '/local/grok' })).toBeDefined();
    expect(() => createAgentProvider({ ...config, GROK_LOGIN_HOME: 'relative' })).toThrow('GROK_LOGIN_HOME');
});

test('auth status reports disabled, missing CLI, api key and oauth modes', async () => {

    const disabled = createAgentAuth({});

    expect(await disabled.status()).toMatchObject({
        mode: 'disabled',
        signedIn: false,
        providerEnabled: false,
        cliInstalled: false,
        ready: false,
        blocker: { code: 'provider_disabled' },
    });
    expect(disabled.login).toBeUndefined();

    const missing = createAgentAuth({ AGENT_PROVIDER: 'grok', GROK_BIN: '/tmp/missing-grok-bin', GROK_LOGIN_HOME: '/local/grok' });

    expect(await missing.status()).toMatchObject({
        mode: 'oauth',
        signedIn: false,
        providerEnabled: true,
        cliInstalled: false,
        ready: false,
        blocker: { code: 'cli_missing' },
    });

    const keyBin = await mkdtemp(join(tmpdir(), 'auth-key-'));

    const keyExecutable = join(keyBin, 'grok');

    await writeFile(keyExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });

    try {

        const key = createAgentAuth({ AGENT_PROVIDER: 'grok', GROK_BIN: keyExecutable, XAI_API_KEY: 'fixture' });

        expect(await key.status()).toMatchObject({ mode: 'apiKey', signedIn: true, providerEnabled: true, cliInstalled: true, ready: true });
        expect(key.login).toBeUndefined();
    } finally {

        await rm(keyBin, { recursive: true, force: true });
    }

    const oauthBin = await mkdtemp(join(tmpdir(), 'auth-oauth-'));

    const oauthExecutable = join(oauthBin, 'grok');

    await writeFile(oauthExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });

    try {

        const oauth = createAgentAuth({ AGENT_PROVIDER: 'grok', GROK_BIN: oauthExecutable, GROK_LOGIN_HOME: oauthBin });

        expect(await oauth.status()).toMatchObject({
            mode: 'oauth',
            signedIn: false,
            providerEnabled: true,
            cliInstalled: true,
            ready: false,
            blocker: { code: 'not_signed_in' },
        });
        expect(oauth.login).toBeDefined();
    } finally {

        await rm(oauthBin, { recursive: true, force: true });
    }
});

test('authStatus and login are exposed over tRPC', async () => {

    const loginHome = await mkdtemp(join(tmpdir(), 'auth-login-'));

    await mkdir(join(loginHome, '.grok'), { recursive: true });

    const executable = join(loginHome, 'fake-grok');

    await writeFile(
        executable,
        `#!/usr/bin/env python3
print('  https://example.test/login', flush=True)
import time
time.sleep(2)
`,
        { mode: 0o700 },
    );

    const auth = createAgentAuth({ AGENT_PROVIDER: 'grok', GROK_BIN: executable, GROK_LOGIN_HOME: loginHome });

    const app = createApp(createContext(loginHome, undefined, undefined, auth));

    try {

        expect(await (await app.request('/trpc/agent.authStatus')).json()).toMatchObject({
            result: {
                data: {
                    mode: 'oauth',
                    signedIn: false,
                    providerEnabled: true,
                    cliInstalled: true,
                    ready: false,
                    blocker: { code: 'not_signed_in' },
                },
            },
        });

        const login = await (await app.request('/trpc/agent.login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })).json();

        expect(login).toMatchObject({ result: { data: { url: 'https://example.test/login' } } });
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
});

test('session subscriptions replay only current progress and latest preview, then deliver live events once', async () => {

    const context = createContext(tmpdir());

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
