import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { $$agent, $$antigravity, $$claudeCode, $$codex, AgentError, type AgentProvider } from '@repo/agent';
import { $$experiment } from '@repo/harness';
import { ConnectionCheckZod, ConnectionStatusZod, type ConnectionInput, type ExperimentEvent } from '@repo/types';

import { createMemoryStore } from './connection-store.ts';
import { createConnections, type ConnectionsOptions } from './connections.ts';
import { createDemoProvider } from './demo-provider.ts';
import { $$designs } from './designs.ts';
import { appRouter, createContext } from './index.ts';
import { createOwnTools, type OwnToolsOptions } from './own-tools.ts';
import { createFakeDb } from './test-db.ts';
import { ACCOUNT, createFakeApis, writeFakeTool, writeFakeTools } from './test-providers.ts';

import type { GrokHost } from './grok-host.ts';

// Claude Code, Codex and Antigravity of the person who runs TendonAI: offered on their own computer, and on
// a server only to them. The tools here are small programs that answer like the real ones.

const folder = await mkdtemp(join(tmpdir(), 'own-tools-'));

afterAll(() => rm(folder, { recursive: true, force: true }));

const NO_GROK: GrokHost = { find: async () => ({ problem: { code: 'cli_missing', title: 'Not here', detail: '', steps: [] } }), forget: async () => {} };

const TOOL_IDS = ['claude-code', 'codex', 'antigravity'] as const;

/** Everything a test writes to the console. */
const log: unknown[][] = [];

const spies: { mockRestore(): void }[] = [];

let home: string;

beforeEach(async () => {

    log.length = 0;
    home = await mkdtemp(join(folder, 'home-'));
    await writeFakeTools(home);

    for (const method of ['log', 'warn', 'error'] as const) spies.push(spyOn(console, method).mockImplementation((...line: unknown[]) => void log.push(line)));
});

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

function setup(options: Partial<ConnectionsOptions> = {}) {

    const connections = createConnections({
        place: 'computer',
        store: createMemoryStore(),
        grok: NO_GROK,
        demo: () => createDemoProvider(),
        fetch: createFakeApis().fetch,
        ...options,
    });

    return {
        connections,
        provider: connections.provider,
        status: async (user?: string) => ConnectionStatusZod.parse(await connections.status(user)),
        save: async (user: string | undefined, input: ConnectionInput) => ConnectionCheckZod.parse(await connections.save(user, input)),
        check: async (user: string | undefined, input: ConnectionInput) => ConnectionCheckZod.parse(await connections.check(user, input)),
    };
}

/** The tools of whoever sits at this computer. None of the real ones on it may start. */
const mine = (options: Partial<OwnToolsOptions> = {}) => createOwnTools({ home, env: { PATH: '/usr/bin:/bin' }, systemFolders: [], ...options });

/** The tools of Ana, who hosts TendonAI and lets others use it. */
const hosted = (options: Partial<OwnToolsOptions> = {}): Partial<ConnectionsOptions> => ({
    place: 'server',
    demo: undefined,
    tools: createOwnTools({ owner: 'ana', home, systemFolders: [], ...options }),
});

/** What the fake tool does in a run when the plan has nothing left. */
const LIMIT_REACHED = `echo '{"type":"assistant","error":"rate_limit","message":{"model":"<synthetic>","content":[]}}'
echo '{"type":"result","subtype":"success","is_error":true,"result":"You have hit your limit"}'; exit 1`;

const calls = () => readFile(join(home, 'calls'), 'utf8').catch(() => '');

async function runOf(provider: AgentProvider | undefined) {

    let text = '';

    const request = {
        role: 'planner' as const,
        experimentId: 'experiment',
        sessionId: crypto.randomUUID(),
        workspace: folder,
        task: { requirements: 'Build a box' },
        previousIterations: [],
        instructions: 'Answer.',
    };

    for await (const event of $$agent.run($$agent.create(provider!), request)) if (event.type === 'agent.message') text += event.message;

    return text;
}

describe('on the own computer', () => {

    test('the three tools stand between Grok Build and the API keys, and only Grok Build is recommended', async () => {

        const { options } = await setup({ tools: mine() }).status();

        expect(options.map(({ id }) => id)).toEqual(['grok-build', ...TOOL_IDS, 'xai', 'openai', 'anthropic', 'google', 'openrouter', 'custom', 'demo']);
        expect(options.filter((option) => option.recommended).map(({ id }) => id)).toEqual(['grok-build']);

        for (const option of options.slice(1, 4)) {

            expect(option).toMatchObject({ needs: 'sign-in', canSignIn: false, available: true });
            expect(option.problem).toBeUndefined();
            expect(option.detail).toContain('on this computer');
        }
    });

    test.each([
        ['claude-code', ['opus', 'fable', 'sonnet'], 'sonnet'],
        ['codex', ['default'], undefined],
        ['antigravity', ['default'], undefined],
    ] as const)('%s can be checked, saved and used, and nothing of its account gets out', async (provider, models, model) => {

        const store = createMemoryStore();

        const { check, save, status, ...app } = setup({ tools: mine(), store });

        const checked = await check(undefined, { provider });

        expect(checked).toMatchObject({ ok: true, model: models[0] });
        expect(checked.ok && checked.models.map(({ id }) => id)).toEqual(expect.arrayContaining([...models]));
        expect(await save(undefined, { provider, model })).toMatchObject({ ok: true, model: model ?? models[0] });

        const now = await status();

        expect(now).toMatchObject({ chosen: true, ready: true, provider, source: 'own', model: model ?? models[0] });
        expect(now.problem).toBeUndefined();
        expect((await app.provider())?.models?.[0]?.id).toBe(model ?? models[0]!);

        for (const secret of Object.values(ACCOUNT)) expect(JSON.stringify([checked, now, await store.load('*'), log])).not.toContain(secret);
    });

    test('a run works with the chosen model, and nothing asks the tool in between', async () => {

        const { save, provider } = setup({ tools: mine() });

        await save(undefined, { provider: 'claude-code', model: 'sonnet' });
        // It works on designs only. What needs a plain answer does without, as with Grok Build.
        expect((await provider())?.ask).toBeUndefined();
        expect(await provider()).toBe(await provider());

        const before = (await calls()).split('\n').length;

        expect(await runOf(await provider())).toBe('From the tool of the operator');

        const started = (await calls()).split('\n').slice(before - 1);

        expect(started.filter((line) => line.includes('--model sonnet'))).toHaveLength(1);
    });

    test('a tool that is missing, too old or signed out says what to do in a terminal', async () => {

        await rm(join(home, '.local/bin/agy'));
        await writeFakeTool(home, 'codex', 'codex-cli 0.12.0');
        await writeFile(join(home, 'claude-signed-out'), '');

        const { status, check, save } = setup({ tools: mine() });

        const { options } = await status();

        const byId = Object.fromEntries(options.map((option) => [option.id, option]));

        expect(byId['claude-code']).toMatchObject({ available: true, problem: { code: 'not_signed_in' } });
        expect(byId['claude-code']!.problem!.steps.join()).toContain('auth login');
        expect(byId.codex).toMatchObject({ available: false, problem: { code: 'cli_outdated' } });
        expect(byId.antigravity).toMatchObject({ available: false, problem: { code: 'cli_missing' } });

        for (const id of TOOL_IDS) {

            expect(byId[id]!.problem!.steps.length).toBeGreaterThan(0);
            expect(await check(undefined, { provider: id })).toMatchObject({ ok: false, problem: { code: byId[id]!.problem!.code } });
            expect((await save(undefined, { provider: id })).ok).toBe(false);
        }

        // Somebody signs in with the tool and checks again.
        await rm(join(home, 'claude-signed-out'));
        expect((await check(undefined, { provider: 'claude-code' })).ok).toBe(true);
        expect((await status()).options[1]!.problem).toBeUndefined();
    });

    test('a stored tool proves itself again before a run when it was replaced', async () => {

        const { check, save, status, provider } = setup({ tools: mine() });

        await save(undefined, { provider: 'claude-code' });
        await writeFakeTool(home, 'claude', '2.1.3 (Claude Code)');

        await expect(runOf(await provider())).rejects.toMatchObject({ code: 'cli_outdated' });
        expect(await calls()).not.toContain('--model');
        expect(await status()).toMatchObject({ chosen: true, ready: false, problem: { code: 'cli_outdated' } });

        await writeFakeTool(home, 'claude');
        expect((await check(undefined, { provider: 'claude-code' })).ok).toBe(true);
        expect(await runOf(await provider())).toBe('From the tool of the operator');
        expect(await status()).toMatchObject({ ready: true });
    });

    test('what a run met stays visible until the tool was checked again', async () => {

        const { save, check, status, provider } = setup({ tools: mine() });

        await save(undefined, { provider: 'claude-code' });
        // The tool takes itself for signed in, but the service refuses the sign-in.
        await writeFile(
            join(home, 'run'),
            `echo '{"type":"assistant","error":"authentication_failed","message":{"model":"<synthetic>","content":[]}}'
echo '{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate"}'; exit 1`,
        );
        await expect(runOf(await provider())).rejects.toMatchObject({ code: 'not_signed_in' });
        expect((await status()).problem).toMatchObject({ code: 'not_signed_in' });
        expect((await status()).problem).toMatchObject({ code: 'not_signed_in' });

        expect((await check(undefined, { provider: 'claude-code', model: 'opus' })).ok).toBe(true);
        expect((await status()).problem).toBeUndefined();
    });

    test('at most two tools are asked at once', async () => {

        let [working, most] = [0, 0];

        for (const tool of [$$claudeCode, $$codex, $$antigravity])
            spies.push(
                spyOn(tool, 'find').mockImplementation(async () => {

                    most = Math.max(most, ++working);
                    await Bun.sleep(20);
                    working--;

                    return { loginHome: home };
                }),
            );

        const { options } = await setup({ tools: mine() }).status();

        expect(most).toBe(2);
        expect(options.slice(1, 4).every((option) => option.problem?.code === 'cli_missing')).toBe(true);
    });

    test('several pages that load together ask each tool once', async () => {

        const { status } = setup({ tools: mine() });

        await Promise.all([status(), status(), status()]);
        await status();

        expect((await calls()).split('\n').filter((line) => /status$/.test(line))).toHaveLength(3);
    });

    test('two connected ones share the look at each tool, and listing them for a team asks none', async () => {

        const store = createMemoryStore();

        const first = setup({ tools: mine(), store });

        await first.save(undefined, { provider: 'claude-code', model: 'sonnet' });
        await first.save(undefined, { provider: 'codex' });

        const before = await calls();

        // After a restart nothing is known about the tools but what is stored.
        const { status, connections } = setup({ tools: mine(), store });

        expect(await connections.crew()).toMatchObject({ provider: 'codex', crew: [{ provider: 'claude-code', name: 'Claude Code', models: [{ id: 'sonnet' }, {}, {}] }] });
        expect(await calls()).toBe(before);

        expect(await status()).toMatchObject({ provider: 'codex', ready: true, others: [{ provider: 'claude-code', model: 'sonnet', ready: true }] });
        expect(
            (await calls())
                .slice(before.length)
                .split('\n')
                .filter((line) => /status$/.test(line)),
        ).toHaveLength(3);
    });

    test('a tool that takes its time does not hold up the page', async () => {

        await writeFile(join(home, '.local/bin/agy'), '#!/bin/sh\nsleep 5\necho 1.5.30\n', { mode: 0o755 });

        // Long enough for the other tools on a busy computer too.
        const { options, problem } = await setup({ tools: mine(), limits: { toolMs: 1500 } }).status();

        expect(options.find(({ id }) => id === 'antigravity')).toMatchObject({
            available: true,
            pending: true,
            problem: { code: 'timed_out', title: 'Still checking Antigravity' },
        });
        expect(options.find(({ id }) => id === 'codex')?.pending).toBeUndefined();
        expect(problem?.code).toBe('not_connected');
    });

    test('a tool that never says how it stands is not ready, and nobody reads of a run', async () => {

        spies.push(spyOn($$codex, 'check').mockRejectedValue(new AgentError('Codex gave no sign of life for 2 minutes, so the run was stopped.', 'timed_out')));

        const { options } = await setup({ tools: mine() }).status();

        const codex = options.find(({ id }) => id === 'codex')!;

        expect(codex).toMatchObject({ problem: { code: 'timed_out', title: 'Codex does not answer' } });
        expect(codex.pending).toBeUndefined();
        expect(codex.problem!.detail).not.toMatch(/\brun\b/);
    });

    test('what a run met is told at once while the tool takes its time, and stays', async () => {

        const { save, status, provider } = setup({ tools: mine(), limits: { toolMs: 100 } });

        await save(undefined, { provider: 'claude-code' });
        await writeFile(join(home, 'run'), LIMIT_REACHED);
        await writeFile(join(home, 'slow'), '1');

        const reason = await runOf(await provider()).catch((error: unknown) => error);

        expect(reason).toMatchObject({ code: 'no_credit' });

        const start = Date.now();

        const { problem, ready } = await status();

        expect(Date.now() - start).toBeLessThan(900);
        // The same words as the run, so the page can tell both in one box. A limit passes by itself, so nothing has to be tried.
        expect(problem).toMatchObject({ code: 'no_credit', detail: (reason as Error).message });
        expect(problem!.hint).toBeUndefined();
        expect(ready).toBe(true);

        await rm(join(home, 'slow'));

        let later = await status();

        for (let attempt = 0; attempt < 100 && later.options.some((option) => option.pending); attempt++) later = await status();

        // Every tool has answered by now, and the answer is the one from before the run.
        expect(later.options.some((option) => option.pending)).toBe(false);
        expect(later.problem?.code).toBe('no_credit');
    }, 20_000);

    test('no app can start their sign-in', async () => {

        const { connections } = setup({ tools: mine() });

        for (const id of TOOL_IDS) await expect(connections.signIn(undefined, id)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    });
});

describe('on a server', () => {

    test('nobody gets the tools by default, and nothing looks for them', async () => {

        const { status, check, save } = setup({ place: 'server', demo: undefined });

        expect((await status('ana')).options.map(({ id }) => id)).toEqual(['grok-build', 'xai', 'openai', 'anthropic', 'google', 'openrouter']);

        for (const provider of TOOL_IDS) {

            expect(await check('ana', { provider })).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
            expect((await save('ana', { provider })).ok).toBe(false);
        }

        expect(await calls()).toBe('');
    });

    test('one account gets those that are switched on, everybody else is refused everywhere', async () => {

        const store = createMemoryStore();

        const { status, check, save, provider } = setup({ ...hosted({ ids: ['claude-code', 'codex'] }), store });

        const { options } = await status('ana');

        expect(options.map(({ id }) => id).slice(0, 4)).toEqual(['grok-build', 'claude-code', 'codex', 'xai']);
        expect(options[1]).toMatchObject({ available: true, detail: 'Works with your own Claude Code sign-in on this server.' });
        expect(await save('ana', { provider: 'claude-code' })).toMatchObject({ ok: true });
        expect(await save('ana', { provider: 'antigravity' })).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
        expect(await runOf(await provider('ana'))).toBe('From the tool of the operator');

        const before = await calls();

        // Not even a record that says otherwise opens it, such as one from the time Ben was the operator.
        await store.save('ben', { provider: 'claude-code', model: 'opus' });

        for (const user of ['ben', 'Ana', '', undefined]) {

            expect(JSON.stringify((await status(user)).options)).not.toMatch(/claude-code|codex|antigravity/);
            expect(await check(user, { provider: 'claude-code' })).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
            expect(await save(user, { provider: 'claude-code' })).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
            expect(await provider(user)).toBeUndefined();
        }

        expect(await status('ben')).toMatchObject({ chosen: false, ready: false, problem: { code: 'not_connected', title: 'Claude Code is switched off here' } });
        expect(await calls()).toBe(before);
    });

    test('the wall holds behind the list of options too', async () => {

        const { tools } = hosted();

        expect(await tools!.look('ben', 'claude-code')).toMatchObject({ models: [], problem: { code: 'not_allowed' } });
        expect((await tools!.look('ben', 'claude-code')).setup).toBeUndefined();
        expect(await calls()).toBe('');
    });

    test('a choice counts as none after the tool was switched off, and what the server brings works again', async () => {

        const store = createMemoryStore();

        await setup({ ...hosted(), store }).save('ana', { provider: 'claude-code' });

        const off = { store, place: 'server' as const, demo: undefined };

        const alone = setup(off);

        expect(await alone.provider('ana')).toBeUndefined();

        const { problem, ...rest } = await alone.status('ana');

        expect(rest).toMatchObject({ chosen: false, ready: false });
        expect(rest.provider).toBeUndefined();
        expect(problem).toMatchObject({ code: 'not_connected', detail: 'This server does not offer Claude Code to your account any more. Choose another AI provider.' });

        const server = { id: 'anthropic' as const, provider: createDemoProvider() };

        const withServer = setup({ ...off, server });

        expect(await withServer.status('ana')).toMatchObject({ chosen: true, ready: true, provider: 'anthropic', source: 'server', problem: { code: 'not_connected' } });
        expect((await withServer.provider('ana'))?.models).toEqual(server.provider.models);
        expect((await withServer.status('ana')).problem?.detail).toContain('Your runs use the AI provider of this server until you choose another one.');

        // So does going on with what the server brings.
        const { problem: after, ...now } = await withServer.connections.remove('ana');

        expect(after).toBeUndefined();
        expect(now).toMatchObject({ chosen: true, ready: true, source: 'server' });
        await setup({ ...hosted(), store }).save('ana', { provider: 'claude-code' });

        // The next choice ends the notice.
        await alone.save('ana', { provider: 'openai', apiKey: 'good-api.openai.com' });
        expect((await alone.status('ana')).problem).toBeUndefined();
    });

    test('the operator reads what to do on the server, without a path', async () => {

        await writeFile(join(home, 'claude-signed-out'), '');
        await writeFakeTool(home, 'codex', 'codex-cli 0.12.0');

        await rm(join(home, '.local/bin/agy'));

        const { status, check } = setup(hosted());

        const { options } = await status('ana');

        expect(options[1]!.problem).toMatchObject({ code: 'not_signed_in', steps: ['claude auth login'] });
        expect(options[1]!.problem!.detail).toContain('on this server');
        expect(options[2]!.problem).toMatchObject({ code: 'cli_outdated' });
        expect(options[3]!.problem).toMatchObject({ code: 'cli_missing' });
        expect(options[3]!.problem!.detail).toContain('on this server');

        for (const { problem } of options.slice(1, 4)) {

            // Somebody else's home folder is not looked at.
            expect(problem!.hint).toContain('as the system user who owns the home folder');
            expect(problem!.detail).not.toContain('computer');
        }

        const answers = JSON.stringify([options, await check('ana', { provider: 'claude-code' }), await check('ana', { provider: 'codex' }), log]);

        expect(answers).not.toContain(home);
    });

    test('Codex is signed in without a browser, before a run and after one', async () => {

        await writeFile(join(home, 'codex-signed-out'), '');

        const { status, save, provider } = setup(hosted());

        const steps = ['codex login --device-auth'];

        expect((await status('ana')).options[2]!.problem).toMatchObject({ code: 'not_signed_in', steps });

        await rm(join(home, 'codex-signed-out'));
        expect((await save('ana', { provider: 'codex' })).ok).toBe(true);
        spies.push(
            spyOn($$codex, 'create').mockReturnValue({
                async *run() {

                    throw new AgentError('The sign-in to Codex is no longer valid. Sign in again.', 'not_signed_in');
                },
                async cancel() {},
            }),
        );
        await expect(runOf(await provider('ana'))).rejects.toMatchObject({ code: 'not_signed_in' });
        expect((await status('ana')).problem).toMatchObject({ code: 'not_signed_in', steps, detail: 'The sign-in to Codex is no longer valid. Sign in again.' });
    });

    test('neither the settings of the server nor its PATH reach a tool', async () => {

        process.env.OWN_TOOLS_TEST = 'secret-of-the-server';

        try {

            const { save, provider } = setup(hosted());

            await save('ana', { provider: 'claude-code' });
            await runOf(await provider('ana'));
        } finally {

            delete process.env.OWN_TOOLS_TEST;
        }

        const environment = await readFile(join(home, 'environment'), 'utf8');

        expect(environment).toContain('HOME=' + home);
        expect(environment).not.toContain('secret-of-the-server');
        expect(environment).not.toContain(process.env.PATH!);
    });

    test('a server that runs as root starts them as the owner of the home, every time', async () => {

        const runAs = { uid: 1234, gid: 1234 };

        const executable = join(home, '.local/bin/claude');

        const find = spyOn($$claudeCode, 'find').mockResolvedValue({ executable, loginHome: home });

        const check = spyOn($$claudeCode, 'check').mockResolvedValue({ version: '2.1.337', signedIn: true, models: [{ id: 'opus', label: 'Opus', detail: '' }] });

        const create = spyOn($$claudeCode, 'create').mockReturnValue(createDemoProvider());

        spies.push(find, check, create);

        const { save, provider } = setup(hosted({ ids: ['claude-code'], runAs }));

        await save('ana', { provider: 'claude-code' });
        await provider('ana');

        expect(find).toHaveBeenCalled();
        expect(create).toHaveBeenCalled();

        for (const [options] of find.mock.calls) expect(options).toMatchObject({ env: {}, home, runAs });

        for (const [options] of [...check.mock.calls, ...create.mock.calls]) {

            expect(options).toMatchObject({ executable, loginHome: home, runAs });
            expect(options).not.toHaveProperty('env');
        }
    });
});

test('in a shared project every run uses what belongs to the account that started it', async () => {

    const store = createMemoryStore();

    const { connections, save } = setup({ ...hosted(), store });

    await save('ana', { provider: 'claude-code' });
    await store.save('ben', { provider: 'claude-code', model: 'opus' });

    const root = join(home, 'experiments');

    await mkdir(root);

    const context = { ...createContext(root, undefined, undefined, connections), db: createFakeDb().db };

    const events: ExperimentEvent[] = [];

    const emit = context.store.emit!;

    context.store.emit = (event) => {

        events.push(event);
        emit(event);
    };

    const as = (user?: string) => appRouter.createCaller({ ...context, user });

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

    const send = (user: string, clientMessageId: string = crypto.randomUUID()) => as(user).agent.sendMessage({ designId, clientMessageId, message: 'Make it longer' });

    const runs = async () => (await calls()).split('\n').filter((line) => line.includes('--model')).length;

    const { sessionId } = await send('ana');

    for (let attempt = 0; attempt < 500 && !events.some((event) => 'sessionId' in event && event.sessionId === sessionId && event.type === 'agent.message'); attempt++)
        await Bun.sleep(10);

    for (let attempt = 0; attempt < 500 && context.sessions?.isActive(experimentId); attempt++) await Bun.sleep(10);

    expect(events.some((event) => event.type === 'agent.message' && event.message.includes('From the tool of the operator'))).toBe(true);

    const before = await runs();

    expect(before).toBeGreaterThan(0);

    // Ben writes into the same project, also a second time with the same message, as a retry does.
    const again = crypto.randomUUID();

    await expect(send('ben', again)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(send('ben', again)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(as('ben').agent.enhancePrompt({ text: 'longer' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await as('ben').agent.models()).models).toEqual([]);
    expect((await as('ana').agent.models()).models.map(({ id }) => id)).toContain('opus');
    expect(await runs()).toBe(before);
});
