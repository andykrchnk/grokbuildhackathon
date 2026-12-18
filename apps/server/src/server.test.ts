import { tmpdir } from 'node:os';

import { test, expect } from 'bun:test';

import { $$agent } from '@repo/agent';

import { createAgentProvider } from './agent-provider.ts';
import { createApp, createContext } from './index.ts';

test('health, input rejection and unavailable sessions', async () => {

    const app = createApp(createContext(tmpdir()));

    expect(await (await app.request('/health')).json()).toEqual({ status: 'ok' });

    const send = (experimentId: string) =>
        app.request('/trpc/agent.sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimentId, message: 'Design' }) });

    expect((await send('../bad')).status).toBe(400);
    expect((await send('demo')).status).toBe(501);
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
        commands: ['engine history'],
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
