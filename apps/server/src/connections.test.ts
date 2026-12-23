import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { $$agent, AgentError, type AgentProvider } from '@repo/agent';
import { ConnectionCheckZod, ConnectionStatusZod, type AgentRequest, type ConnectionInput } from '@repo/types';

import { createMemoryStore, createServerStore, type ConnectionStore } from './connection-store.ts';
import { createConnections, type ConnectionsOptions } from './connections.ts';
import { createDemoProvider } from './demo-provider.ts';
import { createComputerGrok, createServerGrok, type GrokHost } from './grok-host.ts';
import { CHECKS_PER_MINUTE, MAX_GROK_SIGN_INS } from './limits.ts';
import { createFakeDb } from './test-db.ts';
import { createFakeApis, signInFakeGrok, writeFakeGrok } from './test-providers.ts';

const folder = await mkdtemp(join(tmpdir(), 'connections-'));

const executable = await writeFakeGrok(folder);

afterAll(() => rm(folder, { recursive: true, force: true }));

const NO_GROK: GrokHost = { find: async () => ({ problem: { code: 'cli_missing', title: 'Not here', detail: '', steps: ['install it'] } }), forget: async () => {} };

const openai: ConnectionInput = { provider: 'openai', apiKey: 'good-api.openai.com' };

const xai: ConnectionInput = { provider: 'xai', apiKey: 'good-api.grok.com' };

/** Everything a test writes to the console, to look for keys in it. */
const log: unknown[][] = [];

const spies: { mockRestore(): void }[] = [];

beforeEach(() => {

    log.length = 0;

    for (const method of ['log', 'warn', 'error'] as const) spies.push(spyOn(console, method).mockImplementation((...line: unknown[]) => void log.push(line)));
});

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

function setup(options: Partial<ConnectionsOptions> = {}, answers?: Parameters<typeof createFakeApis>[0]) {

    const apis = createFakeApis(answers);

    const connections = createConnections({ place: 'computer', store: createMemoryStore(), grok: NO_GROK, demo: () => createDemoProvider(), fetch: apis.fetch, ...options });

    return {
        ...connections,
        calls: apis.calls,
        /** Every answer must fit the contract, or the web app could not read it. */
        status: async (user?: string) => ConnectionStatusZod.parse(await connections.status(user)),
        save: async (user: string | undefined, input: ConnectionInput) => ConnectionCheckZod.parse(await connections.save(user, input)),
        check: async (user: string | undefined, input: ConnectionInput) => ConnectionCheckZod.parse(await connections.check(user, input)),
    };
}

const question = { system: 'Answer.', message: 'Hello?' };

function runOf(provider: AgentProvider) {

    const request: AgentRequest = {
        role: 'planner',
        experimentId: 'experiment',
        sessionId: crypto.randomUUID(),
        workspace: folder,
        task: { requirements: 'Build a box' },
        previousIterations: [],
        instructions: 'Answer.',
    };

    return (async () => {

        let text = '';

        for await (const event of $$agent.run($$agent.create(provider), request)) if (event.type === 'agent.message') text += event.message;

        return text;
    })();
}

const failing = (error: Error): AgentProvider => ({
    async *run() {

        throw error;
    },
    ask: () => Promise.reject(error),
    async cancel() {},
});

describe('a new user', () => {

    test('has no provider and sees Grok Build first', async () => {

        const { status, provider } = setup();

        const { options, ...rest } = await status();

        expect(rest).toMatchObject({ place: 'computer', chosen: false, ready: false, problem: { code: 'not_connected' } });
        expect(options.map(({ id }) => id)).toEqual(['grok-build', 'xai', 'openai', 'anthropic', 'google', 'openrouter', 'custom', 'demo']);
        expect(options[0]).toMatchObject({ recommended: true, canSignIn: true, available: false, problem: { code: 'cli_missing', steps: ['install it'] } });
        expect(options.slice(1).every((option) => option.available && !option.recommended)).toBe(true);
        expect(await provider()).toBeUndefined();
    });

    test('works with the provider of the server when it brings one', async () => {

        const server = { id: 'anthropic' as const, provider: createDemoProvider(), model: 'model[with=options]' };

        const { status, provider } = setup({ place: 'server', demo: undefined, server });

        expect(await status('ana')).toMatchObject({ chosen: true, ready: true, provider: 'anthropic', source: 'server', fallback: 'anthropic' });
        expect((await status('ana')).model).toBeUndefined();
        expect(await provider('ana')).toBeDefined();
    });

    test('learns that the server has a problem, but not how to fix it', async () => {

        const problem = async () => ({ code: 'not_signed_in' as const, title: 'Sign in', detail: 'In /home/operator', steps: ['HOME=/home/operator grok login'] });

        const server = { id: 'grok-build' as const, provider: createDemoProvider(), problem };

        const hosted = await setup({ place: 'server', demo: undefined, server }).status('ana');

        expect(hosted).toMatchObject({ chosen: true, ready: false, problem: { code: 'not_signed_in', steps: [] } });
        expect(JSON.stringify(hosted)).not.toContain('operator');
        expect((await setup({ server }).status()).problem?.steps).toHaveLength(1);
    });
});

describe('an own key', () => {

    test('is checked for free, proved with one request, stored and used', async () => {

        const store = createMemoryStore();

        const { check, save, status, provider, calls } = setup({ store });

        const models = [
            { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', recommended: true },
            { id: 'gpt-6.3-astra', highUsage: true },
        ];

        const listed = await check(undefined, openai);

        expect(listed).toMatchObject({ ok: true, model: 'gpt-6.2-sol' });
        expect(listed.ok && listed.models.map(({ id }) => id)).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna']);
        expect(calls.map(({ path }) => path)).toEqual(['/v1/models']);
        expect((await status()).chosen).toBe(false);

        expect(await save(undefined, openai)).toMatchObject({ ok: true, model: 'gpt-6.2-sol' });
        expect(calls.filter(({ path }) => path === '/v1/responses')).toHaveLength(1);
        expect(await status()).toMatchObject({ chosen: true, ready: true, provider: 'openai', source: 'own', model: 'gpt-6.2-sol', keyEnding: '.com' });

        // The next start of the server finds it again.
        const restarted = setup({ store });

        expect(await restarted.status()).toMatchObject({ provider: 'openai', source: 'own', keyEnding: '.com' });

        for (const agent of [(await provider())!, (await restarted.provider())!]) {

            expect(agent.models).toMatchObject(models);
            expect(agent.quickModel).toBe('gpt-6-luna');
            expect(await runOf(agent)).toBe('Answer of gpt-6.2-sol for …'.replace('…', openai.apiKey!));
        }

        // The stored key serves another model of the same provider.
        expect(await save(undefined, { provider: 'openai', model: 'gpt-6.3-astra' })).toMatchObject({ ok: true, model: 'gpt-6.3-astra' });
        expect((await provider())!.models![0]!.id).toBe('gpt-6.3-astra');
        expect((await status()).model).toBe('gpt-6.3-astra');
    });

    test('works for Claude too', async () => {

        const { save, provider, status } = setup();

        const saved = await save(undefined, { provider: 'anthropic', apiKey: 'good-api.anthropic.com' });

        expect(saved).toMatchObject({ ok: true, model: 'claude-opus-5-6' });
        expect(saved.ok && saved.models.map(({ id }) => id)).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6']);
        expect(await status()).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-6', keyEnding: '.com' });
        expect(await (await provider())!.ask!(question)).toContain('for good-api.anthropic.com');
        expect(await save(undefined, { provider: 'anthropic', apiKey: 'wrong-key-of-anthropic' })).toMatchObject({ ok: false, problem: { code: 'key_refused' } });
    });

    test('changes nothing when it does not work', async () => {

        let broken = false;

        const { save, check, status, provider } = setup(
            {},
            { 'api.grok.com': ({ path }) => (broken && path.endsWith('/responses') ? Response.json({ error: 'No credit' }, { status: 402 }) : undefined) },
        );

        expect(await check(undefined, { provider: 'openai' })).toMatchObject({ ok: false, problem: { code: 'key_missing' } });
        expect(await save(undefined, openai)).toMatchObject({ ok: true });

        const before = await provider();

        const failures: [ConnectionInput, string][] = [
            [{ provider: 'openai', apiKey: 'sk-wrong-key-of-openai' }, 'key_refused'],
            [{ provider: 'openai', model: 'gpt-0' }, 'model_unavailable'],
            [{ provider: 'google', apiKey: 'AIza-no-network' }, 'unreachable'],
            [{ provider: 'xai' }, 'key_missing'],
            [xai, 'no_credit'],
            [{ provider: 'codex' }, 'not_allowed'],
        ];

        broken = true;

        for (const [input, code] of failures) expect(await save(undefined, input)).toMatchObject({ ok: false, problem: { code } });

        expect(await status()).toMatchObject({ provider: 'openai', model: 'gpt-6.2-sol', ready: true });
        expect(await provider()).toBe(before!);
    });

    test('stays the old one when the new one cannot be stored', async () => {

        const store = createMemoryStore();

        const { save, status } = setup({ store });

        await save(undefined, openai);
        store.save = () => Promise.reject(new Error('disk full, ' + xai.apiKey));

        expect(await save(undefined, xai)).toMatchObject({ ok: false, problem: { code: 'provider_failed' } });
        expect((await status()).provider).toBe('openai');
    });

    test('is forgotten on request, which goes back to the provider of the server', async () => {

        const store = createMemoryStore();

        const server = { id: 'anthropic' as const, provider: createDemoProvider() };

        const { save, remove, provider, status } = setup({ store, server });

        const before = await provider();

        await save(undefined, openai);
        expect(await status()).toMatchObject({ provider: 'openai', fallback: 'anthropic' });

        const after = await remove(undefined);

        expect(after).toMatchObject({ provider: 'anthropic', source: 'server', chosen: true });
        expect(after.keyEnding).toBeUndefined();
        expect(await store.load('*')).toBeUndefined();
        expect((await provider())!.models).toEqual(before!.models);
        expect((await setup({ store }).remove(undefined)).chosen).toBe(false);
    });

    test('loses against a removal that came after it', async () => {

        const reached = Promise.withResolvers<void>();

        const go = Promise.withResolvers<void>();

        const { save, remove, status } = setup(
            {},
            {
                'api.openai.com': async ({ path }) => {

                    if (path !== '/v1/responses') return undefined;
                    reached.resolve();
                    await go.promise;

                    return undefined;
                },
            },
        );

        const slow = save(undefined, openai);

        await reached.promise;
        await remove(undefined);
        go.resolve();

        expect(await slow).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
        expect((await status()).chosen).toBe(false);
    });

    test('never comes back: not in an answer, an error or the log', async () => {

        const leaky: ConnectionStore = { ...createMemoryStore(), save: (owner, { apiKey }) => Promise.reject(new Error(owner + ' ' + apiKey)) };

        const answers: unknown[] = [];

        for (const store of [createMemoryStore(), leaky, createServerStore(createFakeDb().db, 's'.repeat(40))]) {

            const { check, save, status, remove } = setup({ store });

            answers.push(await check(undefined, openai), await save(undefined, openai), await status());

            for (const provider of ['openai', 'xai', 'anthropic'] as const) answers.push(await save(undefined, { provider, apiKey: 'wrong-secret-key' }));
            answers.push(await status(), await remove(undefined));
        }

        const seen = JSON.stringify([answers, log]);

        expect(seen).not.toContain(openai.apiKey!);
        expect(seen).not.toContain('wrong-secret-key');
        expect(seen).toContain('"keyEnding":".com"');
        expect(log.length).toBeGreaterThan(0);
    });

    test('is hidden in the errors of a run', async () => {

        const { save, provider } = setup(
            {},
            { 'api.openai.com': ({ body }) => (body?.model === 'gpt-6-luna' ? Response.json({ error: { message: 'Bad key good-api.openai.com' } }, { status: 418 }) : undefined) },
        );

        await save(undefined, openai);

        const agent = (await provider())!;

        const error = await agent.ask!({ ...question, model: 'gpt-6-luna' }).catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(AgentError);
        expect(Bun.inspect(error)).not.toContain(openai.apiKey!);
    });
});

describe('an own server of models', () => {

    const ollama: ConnectionInput = { provider: 'custom', baseUrl: 'http://localhost:11434/' };

    test('needs no key and works on the own computer', async () => {

        const { save, status } = setup();

        expect(await save(undefined, ollama)).toMatchObject({ ok: true, model: 'qwen3:8b' });
        expect(await status()).toMatchObject({ provider: 'custom', model: 'qwen3:8b', baseUrl: 'http://localhost:11434/v1', ready: true });
    });

    test('never gets the key that was stored for another address', async () => {

        const list = () => Response.json({ data: [{ id: 'model' }] });

        const { save, check, calls } = setup({}, { 'elsewhere.test': list });

        await save(undefined, { ...ollama, apiKey: 'key-for-ollama' });
        expect(calls.every(({ key }) => key === 'key-for-ollama')).toBe(true);

        expect(await check(undefined, { provider: 'custom', baseUrl: 'http://elsewhere.test/v1' })).toMatchObject({ ok: true });
        expect(calls.at(-1)).toMatchObject({ host: 'elsewhere.test', key: null });

        expect(await check(undefined, ollama)).toMatchObject({ ok: true });
        expect(calls.at(-1)?.key).toBe('key-for-ollama');
    });

    test('may have no list and then works with a model the user names', async () => {

        const confirm = { index: 0, id: 'call', type: 'function', function: { name: 'confirm', arguments: '{"ok":true}' } };

        const answer = [{ choices: [{ index: 0, delta: { tool_calls: [confirm] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }, '[DONE]']
            .map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n')
            .join('');

        const { check, save, status, calls } = setup(
            {},
            {
                'nolist.test': ({ path }) =>
                    path === '/v1/chat/completions' ? new Response(answer, { headers: { 'content-type': 'text/event-stream' } }) : new Response('Not found', { status: 404 }),
            },
        );

        const nolist: ConnectionInput = { provider: 'custom', baseUrl: 'http://nolist.test/v1' };

        expect(await check(undefined, nolist)).toMatchObject({ ok: true, models: [] });
        expect(await save(undefined, nolist)).toMatchObject({ ok: false, problem: { code: 'model_unavailable' } });

        expect(await save(undefined, { ...nolist, model: 'qwen3:8b' })).toMatchObject({ ok: true, model: 'qwen3:8b' });
        expect(calls.at(-1)).toMatchObject({ path: '/v1/chat/completions', body: { model: 'qwen3:8b' } });
        expect(await status()).toMatchObject({ provider: 'custom', model: 'qwen3:8b', ready: true });

        // Nothing answers at the wrong address, so the test request is what tells.
        expect(await save(undefined, { ...nolist, baseUrl: 'http://nolist.test/api', model: 'qwen3:8b' })).toMatchObject({ ok: false, problem: { code: 'unreachable' } });
    });

    test('is not called when its address has a password', async () => {

        const { check, calls } = setup();

        for (const baseUrl of ['http://user:password@localhost:11434/v1', 'http://localhost:11434/v1?key=1'])
            expect(await check(undefined, { provider: 'custom', baseUrl })).toMatchObject({ ok: false });
        expect(calls).toEqual([]);
    });
});

describe('a hosted server', () => {

    test('never offers or calls an address users type, and has no demo', async () => {

        const { status, save, check, calls } = setup({ place: 'server', demo: undefined });

        expect((await status('ana')).options.map(({ id }) => id)).toEqual(['grok-build', 'xai', 'openai', 'anthropic', 'google', 'openrouter']);

        for (const input of [{ provider: 'custom', baseUrl: 'http://169.254.169.254/v1' }, { provider: 'demo' }] satisfies ConnectionInput[]) {

            expect(await check('ana', input)).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
            expect(await save('ana', input)).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
        }

        expect(calls).toEqual([]);
    });

    test('ignores a record of a provider that is not offered', async () => {

        const store = createMemoryStore();

        await store.save('ana', { provider: 'custom', baseUrl: 'http://169.254.169.254/v1', model: 'model' });

        const { status, provider } = setup({ place: 'server', demo: undefined, store });

        expect((await status('ana')).chosen).toBe(false);
        expect(await provider('ana')).toBeUndefined();
    });

    test('keeps the providers of its users apart', async () => {

        const { save, status, provider, remove } = setup({ place: 'server', demo: undefined });

        await Promise.all([save('ana', openai), save('ben', xai)]);

        const [ana, ben] = [(await provider('ana'))!, (await provider('ben'))!];

        expect(await runOf(ana)).toBe('Answer of gpt-6.2-sol for good-api.openai.com');
        expect(await runOf(ben)).toBe('Answer of grok-4.7 for good-api.grok.com');
        expect(ben.models!.some(({ id }) => id.startsWith('gpt'))).toBe(false);
        expect(await provider('eve')).toBeUndefined();

        await remove('ana');
        expect((await status('ana')).chosen).toBe(false);
        expect(await status('ben')).toMatchObject({ provider: 'xai', source: 'own' });
        expect(await provider('ben')).toBe(ben);
    });

    test('lets nobody choose for everybody when nobody signs in', async () => {

        const server = { id: 'anthropic' as const, provider: createDemoProvider() };

        const { status, save, remove, signIn, provider, calls } = setup({ place: 'server', demo: undefined, server, locked: true });

        expect(await status()).toMatchObject({ source: 'server', ready: true });
        expect((await status()).options.every(({ available, problem }) => !available && problem?.code === 'not_allowed')).toBe(true);

        for (const attempt of [() => save(undefined, openai), () => remove(undefined), () => signIn(undefined, 'grok-build')])
            await expect(attempt()).rejects.toMatchObject({ code: 'FORBIDDEN' });

        expect(calls).toEqual([]);
        expect(await provider()).toBeDefined();
    });
});

describe('failures', () => {

    test('are remembered until a run works or the connection changes', async () => {

        let refuse: Response | undefined;

        const { save, status, provider } = setup({}, { 'api.openai.com': ({ path }) => (path === '/v1/responses' ? refuse?.clone() : undefined) });

        await save(undefined, openai);

        const agent = (await provider())!;

        refuse = Response.json({ error: { message: 'None left', code: 'credit_balance_exhausted', type: 'insufficient_quota' } }, { status: 429 });
        await expect(runOf(agent)).rejects.toMatchObject({ code: 'no_credit' });

        // A warning, because the user may have added credit in the meantime.
        expect(await status()).toMatchObject({ ready: true, problem: { code: 'no_credit' } });

        refuse = undefined;
        await agent.ask!(question);
        expect((await status()).problem?.code).toBe('no_credit');
        await runOf(agent);
        expect((await status()).problem).toBeUndefined();

        refuse = Response.json({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }, { status: 401 });
        await expect(runOf(agent)).rejects.toMatchObject({ code: 'key_refused' });
        expect(await status()).toMatchObject({ ready: false, problem: { code: 'key_refused' } });

        refuse = undefined;
        expect(await save(undefined, { provider: 'openai' })).toMatchObject({ ok: true });
        expect(await status()).toMatchObject({ ready: true });
        expect((await status()).problem).toBeUndefined();
    });

    test('of the old provider say nothing about the one that was just saved', async () => {

        const reached = Promise.withResolvers<void>();

        const go = Promise.withResolvers<void>();

        let isSlow = false;

        const { save, status, provider } = setup(
            {},
            {
                'api.openai.com': async () => {

                    if (!isSlow) return undefined;
                    reached.resolve();
                    await go.promise;

                    return Response.json({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }, { status: 401 });
                },
            },
        );

        await save(undefined, openai);

        const run = runOf((await provider())!).catch((error: unknown) => error);

        isSlow = true;
        await reached.promise;
        expect(await save(undefined, xai)).toMatchObject({ ok: true });
        go.resolve();

        expect(await run).toMatchObject({ code: 'key_refused' });
        expect(await status()).toMatchObject({ provider: 'xai', ready: true });
        expect((await status()).problem).toBeUndefined();
    });

    test('are over when a check of the same connection works, as far as a free check can tell', async () => {

        let refuse: Response | undefined;

        const { save, check, status, provider } = setup({}, { 'api.openai.com': ({ path }) => (path === '/v1/responses' ? refuse?.clone() : undefined) });

        await save(undefined, openai);

        const agent = (await provider())!;

        refuse = Response.json({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }, { status: 401 });
        await expect(runOf(agent)).rejects.toMatchObject({ code: 'key_refused' });

        // Neither another provider nor another model says anything about this one.
        await check(undefined, xai);
        await check(undefined, { provider: 'openai', model: 'gpt-6.3-astra' });
        expect(await status()).toMatchObject({ ready: false, problem: { code: 'key_refused' } });

        expect(await check(undefined, { provider: 'openai' })).toMatchObject({ ok: true });
        expect(await status()).toMatchObject({ ready: true });
        expect((await status()).problem).toBeUndefined();

        // The list of models works without credit too, so the user hears what shows whether there is some.
        refuse = Response.json({ error: { message: 'None left', code: 'credit_balance_exhausted', type: 'insufficient_quota' } }, { status: 429 });
        await expect(runOf(agent)).rejects.toMatchObject({ code: 'no_credit' });
        await check(undefined, { provider: 'openai' });

        const { problem } = await status();

        // Apart from the detail, which is what the run ended with.
        expect(problem).toMatchObject({ code: 'no_credit', hint: 'Your next request shows whether it worked.' });
        expect(problem!.detail).not.toContain('next request');
    });

    test('that pass by themselves are not shown for ever', async () => {

        for (const code of ['no_credit', 'rate_limited'] as const) {

            const server = { id: 'anthropic' as const, provider: failing(new AgentError('Not now', code)) };

            const { provider, status } = setup({ server, limits: { passingMs: 200 } });

            await expect(runOf((await provider())!)).rejects.toMatchObject({ code });
            expect((await status()).problem?.code).toBe(code);
            await Bun.sleep(220);
            expect((await status()).problem).toBeUndefined();
        }
    });

    test('are over when a provider that could not be reached answers again', async () => {

        let isOff = false;

        const off = () => {

            if (isOff) throw new TypeError('Unable to connect');

            return undefined;
        };

        const { save, status, provider, calls } = setup({ limits: { lookAgainMs: 100 } }, { 'localhost:11434': off });

        await save(undefined, { provider: 'custom', baseUrl: 'http://localhost:11434' });

        const agent = (await provider())!;

        isOff = true;
        await expect(agent.ask!(question)).rejects.toMatchObject({ code: 'unreachable' });
        expect((await status()).problem?.code).toBe('unreachable');

        // The page asks often, the provider is asked now and then.
        const before = calls.length;

        await status();
        expect(calls).toHaveLength(before);

        isOff = false;
        await Bun.sleep(120);
        expect((await status()).problem).toBeUndefined();
        expect(calls.at(-1)).toMatchObject({ path: '/v1/models' });
    });

    test('of the server concern only the user who met them, and never block', async () => {

        const server = { id: 'anthropic' as const, provider: failing(new AgentError('Refused', 'key_refused')) };

        const { provider, status } = setup({ place: 'server', demo: undefined, server });

        await expect(runOf((await provider('ana'))!)).rejects.toThrow('Refused');
        expect(await status('ana')).toMatchObject({ ready: true, problem: { code: 'key_refused' } });
        expect((await status('ben')).problem).toBeUndefined();
    });

    test('of a single request are not remembered', async () => {

        for (const error of [new AgentError('Too long', 'context_too_long'), new AgentError('No code'), new Error('Bug')]) {

            const { provider, status } = setup({ server: { id: 'demo', provider: failing(error) } });

            await expect(runOf((await provider())!)).rejects.toThrow(error.message);
            expect((await status()).problem).toBeUndefined();
        }
    });
});

test('one user can run only a few checks at a time and per minute', async () => {

    const go = Promise.withResolvers<undefined>();

    const { check } = setup({ place: 'server', demo: undefined, limits: { checksPerMinute: 4 } }, { 'api.openai.com': () => go.promise });

    const running = [check('ana', openai), check('ana', openai)];

    await expect(check('ana', openai)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await check('ben', xai)).toMatchObject({ ok: true });
    go.resolve(undefined);
    await Promise.all(running);

    expect(await check('ana', xai)).toMatchObject({ ok: true });
    expect(await check('ana', xai)).toMatchObject({ ok: true });
    await expect(check('ana', xai)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
});

test('a check that takes too long ends with words for the user', async () => {

    const { check, save } = setup({ limits: { checkMs: 50 } }, { 'api.openai.com': () => new Promise<undefined>(() => {}) });

    expect(await check(undefined, openai)).toMatchObject({ ok: false, problem: { code: 'timed_out' } });
    expect(await save(undefined, openai)).toMatchObject({ ok: false, problem: { code: 'timed_out' } });
});

test('the scripted demo needs nothing', async () => {

    const { save, status, provider } = setup();

    expect(await save(undefined, { provider: 'demo' })).toEqual({ ok: true, models: [] });
    expect(await status()).toMatchObject({ provider: 'demo', source: 'own', ready: true });
    expect((await provider())!.hostTools).toBe(createDemoProvider().hostTools!);
});

describe('Grok Build', () => {

    async function untilStatus(status: () => Promise<{ signIn?: unknown }>) {

        for (let attempt = 0; attempt < 100 && (await status()).signIn; attempt++) await Bun.sleep(30);
    }

    async function computer() {

        const home = await mkdtemp(join(folder, 'home-'));

        return { home, ...setup({ grok: createComputerGrok({ env: { GROK_BIN: executable, GROK_LOGIN_HOME: home, PATH: '/usr/bin:/bin' }, home }) }) };
    }

    test('is offered with a sign-in, which the app starts and follows', async () => {

        const { home, status, save, signIn, provider, close } = await computer();

        try {

            const [grok] = (await status()).options;

            expect(grok).toMatchObject({ available: true, problem: { code: 'not_signed_in' } });
            expect(grok!.problem!.steps[0]).toContain('login --device-code');
            expect(await save(undefined, { provider: 'grok-build' })).toMatchObject({ ok: false, problem: { code: 'not_signed_in' } });

            // Two clicks, one sign-in.
            const [first, second] = await Promise.all([signIn(undefined, 'grok-build'), signIn(undefined, 'grok-build')]);

            expect(first).toEqual({ url: 'https://accounts.x.ai/oauth2/device?user_code=fixture' });
            expect(second).toEqual(first);
            expect((await status()).signIn).toEqual({ provider: 'grok-build', url: first.url });

            await writeFile(join(home, 'finish'), '');
            await untilStatus(status);

            expect((await status()).options[0]!.problem).toBeUndefined();
            expect((await status()).chosen).toBe(false);

            const saved = await save(undefined, { provider: 'grok-build' });

            expect(saved).toMatchObject({ ok: true, model: 'grok-4.7' });
            expect(await status()).toMatchObject({ provider: 'grok-build', source: 'own', model: 'grok-4.7', ready: true });
            expect((await provider())!.models!.map(({ id }) => id)).toEqual(['grok-4.7', 'composer-2.5']);
            // The sign-in is enough for a team and for messages during a run.
            expect(await provider()).toMatchObject({ hostTools: true, ownProcess: true });

            // Signed out in the terminal: runs say why, and the page knows before one starts.
            await rm(join(home, '.grok/auth.json'));
            expect(await status()).toMatchObject({ ready: false, problem: { code: 'not_signed_in' } });
        } finally {

            close();
        }
    }, 30_000);

    test('says when a sign-in failed, and nothing when it was cancelled', async () => {

        const { home, status, signIn, cancelSignIn, close } = await computer();

        try {

            await signIn(undefined, 'grok-build');
            await writeFile(join(home, 'finish'), 'denied');
            await untilStatus(status);
            expect((await status()).problem?.code).toBe('sign_in_failed');

            await rm(join(home, 'finish'));
            await signIn(undefined, 'grok-build');

            const after = ConnectionStatusZod.parse(await cancelSignIn(undefined));

            expect(after.signIn).toBeUndefined();
            expect(after.problem?.code).toBe('not_connected');
            await Bun.sleep(200);
            expect((await status()).problem?.code).toBe('not_connected');

            // Cancelled before the page was even there.
            const early = signIn(undefined, 'grok-build').catch((error: unknown) => error);

            await cancelSignIn(undefined);
            expect(await early).toMatchObject({ code: 'PRECONDITION_FAILED' });
            expect((await status()).signIn).toBeUndefined();
            expect((await status()).problem?.code).toBe('not_connected');

            await expect(signIn(undefined, 'codex')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        } finally {

            close();
        }
    }, 30_000);

    test('that disappears makes every request fail with the reason', async () => {

        const store = createMemoryStore();

        await store.save('*', { provider: 'grok-build', model: 'grok-4.7' });

        const { provider, status } = setup({ store });

        const agent = (await provider())!;

        await expect(runOf(agent)).rejects.toMatchObject({ code: 'cli_missing' });
        expect(await status()).toMatchObject({ provider: 'grok-build', ready: false, problem: { code: 'cli_missing' } });
    });

    test('that a run finds signed out names the command for it, until somebody signed in again', async () => {

        const { home, save, status, provider } = await computer();

        await signInFakeGrok(home);
        await writeFile(join(home, 'run'), `echo '{"type":"error","message":"You are not authenticated."}'; exit 1`);
        await save(undefined, { provider: 'grok-build' });
        await expect(runOf((await provider())!)).rejects.toMatchObject({ code: 'not_signed_in' });

        const { problem } = await status();

        // The command for this CLI and this sign-in, not one for any other.
        expect(problem?.code).toBe('not_signed_in');
        expect(problem!.steps[0]).toContain(home);
        expect(problem!.steps[0]).toContain(executable);

        // In the terminal, which the app does not see.
        await signInFakeGrok(home);
        expect(await status()).toMatchObject({ ready: true });
        expect((await status()).problem).toBeUndefined();
    }, 30_000);

    test('forgets a sign-in that a run stores after the user removed it, but not a new one', async () => {

        const homes = join(folder, 'homes-of-runs');

        const home = join(homes, 'u-ana');

        const signedIn = () => existsSync(join(home, '.grok/auth.json'));

        const { save, remove, provider } = setup({
            place: 'server',
            demo: undefined,
            grok: createServerGrok({ executable, homes, firstUid: 20_000, production: false, uid: 501 }),
        });

        /** Starts a run that stores its sign-in when it ends, as the real one does after it renewed it. */
        async function start() {

            const marks = await mkdtemp(join(folder, 'marks-'));

            await signInFakeGrok(home);
            await writeFile(
                join(home, 'run'),
                `touch "${marks}/started"
while [ ! -f "${marks}/go" ]; do sleep 0.02; done
mkdir -p "$HOME/.grok"
echo '{"cursor::session":{"key":"renewed"}}' > "$HOME/.grok/auth.json"
echo '{"type":"end","stopReason":"end_turn"}'
exit 0
`,
            );
            expect(await save('ana', { provider: 'grok-build' })).toMatchObject({ ok: true });

            const run = runOf((await provider('ana'))!);

            for (let attempt = 0; attempt < 500 && !existsSync(join(marks, 'started')); attempt++) await Bun.sleep(10);

            return async () => {

                await writeFile(join(marks, 'go'), '');
                await run;
            };
        }

        const end = await start();

        await remove('ana');
        expect(signedIn()).toBe(false);
        await end();
        expect(signedIn()).toBe(false);

        // Connected again while the old run still works.
        const endAgain = await start();

        await remove('ana');
        await signInFakeGrok(home);
        expect(await save('ana', { provider: 'grok-build' })).toMatchObject({ ok: true });
        await endAgain();
        expect(signedIn()).toBe(true);
    }, 30_000);

    test('on a server belongs to each user alone', async () => {

        const homes = join(folder, 'homes');

        const { status, save, remove, provider } = setup({
            place: 'server',
            demo: undefined,
            grok: createServerGrok({ executable, homes, firstUid: 20_000, production: false, uid: 501 }),
        });

        expect((await status('ana')).options[0]).toMatchObject({ available: true, problem: { code: 'not_signed_in', steps: [] } });
        await signInFakeGrok(join(homes, 'u-ana'));

        expect(await save('ana', { provider: 'grok-build' })).toMatchObject({ ok: true, model: 'grok-4.7' });
        expect(await save('ben', { provider: 'grok-build' })).toMatchObject({ ok: false, problem: { code: 'not_signed_in' } });
        expect(await provider('ben')).toBeUndefined();

        // The sign-in goes with the choice.
        await remove('ana');
        expect((await status('ana')).options[0]!.problem?.code).toBe('not_signed_in');
    }, 30_000);
});

describe('an account that anybody can create', () => {

    const newOwner = () => 'acct:' + crypto.randomUUID();

    const folderOf = (homes: string, owner: string) => join(homes, owner.replace('acct:', 'a-'));

    const serverOf = () => ({ id: 'anthropic' as const, provider: createDemoProvider(), model: 'claude-opus-5-6' });

    /** A server for everybody, with a provider of its own and Grok Build installed. */
    async function hosted(options: Partial<ConnectionsOptions> = {}, answers?: Parameters<typeof createFakeApis>[0]) {

        const homes = join(await mkdtemp(join(folder, 'accounts-')), 'homes');

        const grok = createServerGrok({ executable, homes, firstUid: 20_000, production: false, uid: 501, space: async () => ({ free: Infinity, total: Infinity }) });

        return { homes, grok, ...setup({ place: 'server', demo: undefined, server: serverOf(), grok, ...options }, answers) };
    }

    async function until(isDone: () => boolean | Promise<boolean>) {

        for (let attempt = 0; attempt < 1500 && !(await isDone()); attempt++) await Bun.sleep(10);

        expect(await isDone()).toBe(true);
    }

    test('never runs on the provider of the server and never hears of it', async () => {

        const store = createMemoryStore();

        const { status, provider, save, remove } = await hosted({ store });

        const owner = newOwner();

        const isAlone = async (answer: unknown) => {

            expect(answer).toMatchObject({ chosen: false, ready: false, problem: { code: 'not_connected' } });
            expect(answer).not.toHaveProperty('provider');
            expect((answer as { fallback?: string }).fallback).toBeUndefined();
            expect(JSON.stringify((answer as { problem: unknown }).problem)).not.toContain('of this server');
            expect(await provider(owner)).toBeUndefined();
        };

        await isAlone(await status(owner));

        expect(await save(owner, openai)).toMatchObject({ ok: true });
        expect((await status(owner)).fallback).toBeUndefined();
        expect(await runOf((await provider(owner))!)).toContain('for ' + openai.apiKey);
        await isAlone(await remove(owner));

        // A record of something that is not offered to them opens nothing either.
        for (const id of ['claude-code', 'custom', 'demo'] as const) {

            await store.save(owner, { provider: id, baseUrl: 'http://localhost:11434/v1', model: 'model' });
            await isAlone(await status(owner));
        }

        expect(await status('ana')).toMatchObject({ source: 'server', fallback: 'anthropic', ready: true });
    });

    test('may do so as an admin, and only as long as it is one', async () => {

        const admins = new Set([newOwner()]);

        const [owner] = admins as unknown as [string];

        const { status, provider } = await hosted({ mayUseServer: (user) => admins.has(user) });

        expect(await status(owner)).toMatchObject({ source: 'server', fallback: 'anthropic' });
        expect(await provider(owner)).toBeDefined();

        // The option decides alone, so a name from the settings gets nothing without it.
        expect(await provider('ana')).toBeUndefined();

        admins.clear();
        expect(await status(owner)).toMatchObject({ chosen: false, problem: { code: 'not_connected' } });
        expect(await provider(owner)).toBeUndefined();
    });

    test('signs in to Grok Build, uses it and removes it', async () => {

        const { homes, status, signIn, save, check, provider, remove } = await hosted();

        const owner = newOwner();

        expect((await status(owner)).options[0]).toMatchObject({ id: 'grok-build', available: true, problem: { code: 'not_signed_in' } });

        // Only a sign-in makes a folder.
        expect(await check(owner, { provider: 'grok-build' })).toMatchObject({ ok: false, problem: { code: 'not_signed_in' } });
        expect(existsSync(folderOf(homes, owner))).toBe(false);

        const { url } = await signIn(owner, 'grok-build');

        expect((await status(owner)).signIn).toEqual({ provider: 'grok-build', url });
        await writeFile(join(folderOf(homes, owner), 'finish'), '');
        await until(async () => !(await status(owner)).signIn);

        expect(await save(owner, { provider: 'grok-build' })).toMatchObject({ ok: true, model: 'grok-4.7' });
        expect(await status(owner)).toMatchObject({ provider: 'grok-build', source: 'own', ready: true });
        expect((await provider(owner))!.models).toHaveLength(2);
        expect((await status(newOwner())).chosen).toBe(false);

        expect(await remove(owner)).toMatchObject({ chosen: false });
        expect(await readdir(folderOf(homes, owner))).toEqual([]);
    }, 30_000);

    test('uses the program that everybody shares for each start of Grok Build', async () => {

        const { homes, grok } = await hosted();

        const starts = join(homes, '../starts');

        const noting = join(homes, '../grok');

        await writeFile(noting, `#!/bin/sh\necho "$1 $GROK_AGENT_HOST_RUNTIME_DIR" >> "${starts}"\nexec "${executable}" "$@"\n`, { mode: 0o755 });

        // As a server that runs as root answers when somebody starts the CLI.
        async function find(...input: Parameters<GrokHost['find']>) {

            const found = await grok.find(...input);

            return 'problem' in found ? found : { ...found, executable: noting, runtime: input[1]?.prepare ? '/shared' : undefined };
        }

        const { status, signIn, check, save, provider } = setup({ place: 'server', demo: undefined, grok: { ...grok, find } });

        const owner = newOwner();

        await signIn(owner, 'grok-build');
        await writeFile(join(folderOf(homes, owner), 'finish'), '');
        await until(async () => !(await status(owner)).signIn);
        await writeFile(join(folderOf(homes, owner), 'run'), `echo '{"type":"end","stopReason":"end_turn"}'\n`);
        await check(owner, { provider: 'grok-build' });
        await save(owner, { provider: 'grok-build' });
        await runOf((await provider(owner))!);

        const lines = (await readFile(starts, 'utf8')).trim().split('\n');

        // Asking for the version needs only the small program.
        expect(new Set(lines)).toEqual(new Set(['login /shared', '--version ', 'models /shared', '--prompt-file /shared']));
    }, 30_000);

    test('leaves nothing behind after a sign-in that came to nothing', async () => {

        const { homes, status, signIn, cancelSignIn } = await hosted();

        const owner = newOwner();

        const home = folderOf(homes, owner);

        const isEmpty = async () => (await readdir(home)).length === 0;

        await signIn(owner, 'grok-build');
        await writeFile(join(home, 'unpacked'), '');
        await cancelSignIn(owner);
        await until(isEmpty);

        await signIn(owner, 'grok-build');
        await writeFile(join(home, 'finish'), 'denied');
        await until(isEmpty);
        expect((await status(owner)).problem?.code).toBe('sign_in_failed');

        // One that is stored outlives another try.
        await signInFakeGrok(home);
        await signIn(owner, 'grok-build');
        await cancelSignIn(owner);
        await Bun.sleep(200);
        expect((await status(owner)).options[0]!.problem).toBeUndefined();
    }, 30_000);

    test('waits when too many sign in at once, and the team does not', async () => {

        const { homes, signIn, cancelSignIn, close } = await hosted();

        const owners = Array.from({ length: MAX_GROK_SIGN_INS + 1 }, newOwner);

        const last = owners.at(-1)!;

        try {

            await Promise.all(owners.slice(0, -1).map((owner) => signIn(owner, 'grok-build')));
            await expect(signIn(last, 'grok-build')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
            expect(existsSync(folderOf(homes, last))).toBe(false);

            expect((await signIn(owners[0]!, 'grok-build')).url).toStartWith('https://');
            expect((await signIn('ana', 'grok-build')).url).toStartWith('https://');

            await Promise.all([cancelSignIn('ana'), cancelSignIn(owners[0]!)]);

            await until(() =>
                signIn(last, 'grok-build').then(
                    () => true,
                    () => false,
                ),
            );
        } finally {

            close();
        }
    }, 30_000);

    test('has fewer checks per minute than the team', async () => {

        const { check } = await hosted();

        const owner = newOwner();

        for (let attempt = 0; attempt < CHECKS_PER_MINUTE; attempt++) expect(await check(owner, openai)).toMatchObject({ ok: true });
        await expect(check(owner, openai)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

        for (let attempt = 0; attempt <= CHECKS_PER_MINUTE; attempt++) expect(await check('ana', openai)).toMatchObject({ ok: true });
    });

    test('is disconnected completely when its folder cannot be emptied, which is tried again', async () => {

        const { homes, grok, ...rest } = await hosted();

        let isBroken = true;

        const { save, status, provider, remove, tidy } = setup({
            place: 'server',
            demo: undefined,
            grok: { ...grok, forget: (...input) => (isBroken ? Promise.reject(new Error('Busy: ' + homes)) : grok.forget(...input)) },
        });

        const owner = newOwner();

        const home = folderOf(homes, owner);

        await rest.signIn(owner, 'grok-build');
        await writeFile(join(home, 'finish'), '');
        await until(async () => !(await rest.status(owner)).signIn);
        await save(owner, { provider: 'grok-build' });

        const error = await remove(owner).catch((reason: unknown) => reason);

        expect(error).toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: expect.stringContaining('is disconnected') });
        expect(Bun.inspect([error, log])).not.toContain(homes);
        expect((await status(owner)).chosen).toBe(false);
        expect(await provider(owner)).toBeUndefined();

        await tidy();
        expect(existsSync(join(home, '.grok/auth.json'))).toBe(true);
        isBroken = false;
        await tidy();
        expect(existsSync(join(home, '.grok/auth.json'))).toBe(false);
    }, 30_000);

    test('leaves no conversation in its Grok folder once the last of its runs has ended', async () => {

        let isBroken = false;

        const { homes, grok, ...rest } = await hosted();

        const { save, provider } = setup({
            place: 'server',
            demo: undefined,
            grok: { ...grok, forgetChats: (...input) => (isBroken ? Promise.reject(new Error('Busy: ' + homes)) : grok.forgetChats!(...input)) },
        });

        const owner = newOwner();

        const home = folderOf(homes, owner);

        await rest.signIn(owner, 'grok-build');
        await writeFile(join(home, 'finish'), '');
        await until(async () => !(await rest.status(owner)).signIn);

        const marks = await mkdtemp(join(folder, 'marks-'));

        // As the real one, which keeps the whole conversation in one place and the prompt in another.
        await writeFile(
            join(home, 'run'),
            `for me in first second third; do if mkdir "${marks}/$me" 2>/dev/null; then break; fi; done
for chats in "$HOME/.grok/agent-host/sessions/$me" "$HOME/.grok/sessions/$me"; do mkdir -p "$chats"; echo 'Build a box' > "$chats/prompt"; done
touch "${marks}/$me/started"
while [ ! -f "${marks}/$me/go" ]; do sleep 0.02; done
echo '{"type":"end","stopReason":"end_turn"}'
exit 0
`,
        );
        await save(owner, { provider: 'grok-build' });

        async function start(name: string) {

            const run = runOf((await provider(owner))!);

            await until(() => existsSync(join(marks, name, 'started')));

            return async () => {

                await writeFile(join(marks, name, 'go'), '');
                await run;
            };
        }

        const chats = async () => (await readdir(home, { recursive: true })).filter((path) => path.endsWith('/prompt')).length;

        const endFirst = await start('first');

        const endSecond = await start('second');

        await endFirst();
        expect(await chats()).toBe(4);
        await endSecond();
        expect(await chats()).toBe(0);
        expect(existsSync(join(home, '.grok/auth.json'))).toBe(true);

        // The answer is there already, so what cannot be erased yet is only something for the log.
        const endThird = await start('third');

        isBroken = true;
        await endThird();
        expect(Bun.inspect(log)).toContain('Could not clean');
        expect(Bun.inspect(log)).not.toContain(homes);

        await rest.tidy();
        expect(await chats()).toBe(0);
        expect(existsSync(join(home, '.grok/auth.json'))).toBe(true);
    }, 30_000);

    test('that is deleted leaves nothing, also while it signs in, and cannot connect again', async () => {

        const store = createMemoryStore();

        const { homes, save, status, signIn, provider, check, forgetUser } = await hosted({ store });

        const [owner, other] = [newOwner(), newOwner()];

        await Promise.all([save(owner, openai), save(other, openai)]);
        await signIn(owner, 'grok-build');
        await writeFile(join(folderOf(homes, owner), 'unpacked'), '');

        await forgetUser(owner);
        expect(await store.load(owner)).toBeUndefined();
        expect(await readdir(homes)).toEqual([]);

        // The cookie is refused elsewhere. These are requests that were already on their way.
        await expect(check(owner, openai)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(save(owner, openai)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(signIn(owner, 'grok-build')).rejects.toMatchObject({ code: 'FORBIDDEN' });
        expect(await provider(owner)).toBeUndefined();
        expect((await status(owner)).chosen).toBe(false);

        await forgetUser(owner);
        await forgetUser(newOwner());
        expect(await status(other)).toMatchObject({ provider: 'openai', ready: true });
    }, 30_000);

    test('that is deleted does not come back with a save that was under way', async () => {

        const records = createMemoryStore();

        const reached = Promise.withResolvers<void>();

        const go = Promise.withResolvers<void>();

        // The database can take its time with a record.
        const store: ConnectionStore = {
            ...records,
            async save(owner, record) {

                reached.resolve();
                await go.promise;
                await records.save(owner, record);
            },
        };

        const { save, forgetUser } = await hosted({ store });

        const owner = newOwner();

        const slow = save(owner, openai);

        await reached.promise;

        const deleted = forgetUser(owner);

        go.resolve();
        await Promise.all([slow, deleted]);
        expect(await records.load(owner)).toBeUndefined();
    });

    test('that is deleted during a run of its Grok Build leaves nothing after it', async () => {

        const { homes, save, provider, forgetUser, signIn, status } = await hosted();

        const owner = newOwner();

        const home = folderOf(homes, owner);

        await signIn(owner, 'grok-build');
        await writeFile(join(home, 'finish'), '');
        await until(async () => !(await status(owner)).signIn);

        const marks = await mkdtemp(join(folder, 'marks-'));

        // As the real one, which stores its sign-in again after it renewed it.
        await writeFile(
            join(home, 'run'),
            `touch "${marks}/started"
while [ ! -f "${marks}/go" ]; do sleep 0.02; done
mkdir -p "$HOME/.grok"
echo '{"cursor::session":{"key":"renewed"}}' > "$HOME/.grok/auth.json"
echo '{"type":"end","stopReason":"end_turn"}'
exit 0
`,
        );
        await save(owner, { provider: 'grok-build' });

        const run = runOf((await provider(owner))!);

        await until(() => existsSync(join(marks, 'started')));
        await forgetUser(owner);
        await writeFile(join(marks, 'go'), '');
        await run;
        expect(await readdir(homes)).toEqual([]);
    }, 30_000);
});
