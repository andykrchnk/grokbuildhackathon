import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { $$agent, type AgentProvider } from '@repo/agent';
import { AgentProblemCodeZod, ConnectionCheckZod, ConnectionStatusZod, type AgentRequest, type CliId, type ProviderId } from '@repo/types';

import { TOOLS, USER_TOOLS, type HomeToolId, type UserToolId } from './cli-tools.ts';
import { forUser } from './connection-problems.ts';
import { createMemoryStore, type ConnectionStore } from './connection-store.ts';
import { createConnections, type ConnectionsOptions } from './connections.ts';
import { createServerGrok, type GrokHost } from './grok-host.ts';
import { createApp, createContext } from './index.ts';
import { CHECKS_PER_MINUTE } from './limits.ts';
import { createOwnTools } from './own-tools.ts';
import { createFakeDb } from './test-db.ts';
import { ACCOUNT, GOOD_CODE, writeFakeGrok, writeFakeTools, writeFakeUserTools } from './test-providers.ts';

// Claude Code and Codex on a server whose operator set USER_TOOLS: every user signs in with an account of
// their own. Where the setting is missing, own-tools.test.ts and connections.test.ts say what holds.

const folder = await mkdtemp(join(tmpdir(), 'user-tools-'));

afterAll(() => rm(folder, { recursive: true, force: true }));

/** Everything a test writes to the console, to look for codes and links in it. */
const log: unknown[][] = [];

const spies: { mockRestore(): void }[] = [];

const closing: (() => void)[] = [];

beforeEach(() => {

    log.length = 0;

    for (const method of ['log', 'warn', 'error'] as const) spies.push(spyOn(console, method).mockImplementation((...line: unknown[]) => void log.push(line)));
});

afterEach(() => {

    closing.splice(0).forEach((close) => close());
    spies.splice(0).forEach((spy) => spy.mockRestore());
});

interface HostedOptions extends Partial<ConnectionsOptions> {
    ids?: readonly UserToolId[];
    /** Changes what the server knows about the homes. */
    change?: (grok: GrokHost) => GrokHost;
}

/** A server for everybody with Grok Build, Claude Code and Codex. */
async function hosted({ ids = USER_TOOLS, change = (grok) => grok, ...options }: HostedOptions = {}) {

    const place = await mkdtemp(join(folder, 'server-'));

    const homes = join(place, 'homes');

    const { claude, codex } = await writeFakeUserTools(place);

    const programs = { 'claude-code': claude, codex };

    const server = createServerGrok({
        executable: await writeFakeGrok(place),
        userTools: new Map(ids.map((id) => [id, programs[id]])),
        homes,
        firstUid: 20_000,
        production: false,
        uid: 501,
        platform: 'linux',
        space: async () => ({ free: Infinity, total: Infinity }),
    });

    const connections = createConnections({ place: 'server', store: createMemoryStore(), grok: change(server), ...options });

    closing.push(connections.close);

    return {
        ...connections,
        connections,
        place,
        homes,
        /** Every answer must fit the contract, or the web app could not read it. */
        status: async (user: string) => ConnectionStatusZod.parse(JSON.parse(JSON.stringify(await connections.status(user)))),
        save: async (user: string, provider: ProviderId) => ConnectionCheckZod.parse(await connections.save(user, { provider })),
        starts: async () => (await readFile(join(place, 'starts'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean),
        home: (owner: string, tool: HomeToolId) => join(homes, (tool === 'grok-build' ? '' : tool + '-') + owner.replace(/^(?!acct:)/, 'u-').replace('acct:', 'a-')),
    };
}

type Hosted = Awaited<ReturnType<typeof hosted>>;

const newOwner = () => 'acct:' + crypto.randomUUID();

async function until(isDone: () => boolean | Promise<boolean>) {

    for (let attempt = 0; attempt < 1500 && !(await isDone()); attempt++) await Bun.sleep(10);

    expect(await isDone()).toBe(true);
}

const filesIn = async (home: string) =>
    (await readdir(home, { recursive: true, withFileTypes: true }).catch(() => []))
        .filter((entry) => !entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

/** Signs a user in to a tool, which connects nothing yet. */
async function signInTo({ signIn, finishSignIn, status, home }: Hosted, owner: string, tool: HomeToolId) {

    await signIn(owner, tool);

    if (tool === 'claude-code') await finishSignIn(owner, GOOD_CODE);
    else await writeFile(join(home(owner, tool), 'finish'), '');
    await until(async () => !(await status(owner)).signIn);
}

/** Signs a user in to a tool and connects it. */
async function connect(server: Hosted, owner: string, tool: HomeToolId) {

    await signInTo(server, owner, tool);
    expect(await server.save(owner, tool)).toMatchObject({ ok: true });
}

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

const optionOf = async ({ status }: Pick<Hosted, 'status'>, owner: string, tool: CliId) => (await status(owner)).options.find(({ id }) => id === tool);

const SIGNED_OUT = { available: true, canSignIn: true, problem: { code: 'not_signed_in', steps: [] } };

describe('the choice of a user', () => {

    test('has a sign-in to each tool of USER_TOOLS, for the team and for accounts that anybody can create', async () => {

        const server = await hosted();

        for (const owner of ['ana', newOwner()]) {

            const { options } = await server.status(owner);

            expect(options.map(({ id }) => id).slice(0, 4)).toEqual(['grok-build', 'claude-code', 'codex', 'xai']);
            expect(options[1]).toMatchObject({ ...SIGNED_OUT, detail: 'Works with your own Claude Pro or Max plan. You sign in here, no API key needed.' });
            expect(options[2]).toMatchObject({ ...SIGNED_OUT, detail: 'Works with your own personal ChatGPT plan. You sign in here, no API key needed.' });
            expect(options[2]?.problem?.detail).toContain('on this server, not on your computer');
            expect(JSON.stringify(options)).not.toContain(folder);
        }

        // Only a sign-in makes a folder.
        expect(await readdir(server.homes).catch(() => [])).toEqual([]);
    });

    test('has only what the setting names, and a record of the other one counts as none', async () => {

        const store = createMemoryStore();

        const { status, signIn, save, provider } = await hosted({ ids: ['codex'], store });

        await store.save('ana', { provider: 'claude-code', model: 'opus' });

        const { options, problem, chosen } = await status('ana');

        expect(options.map(({ id }) => id).slice(0, 3)).toEqual(['grok-build', 'codex', 'xai']);
        expect(chosen).toBe(false);
        expect(problem?.title).toBe('Claude Code is switched off here');
        expect(await provider('ana')).toBeUndefined();
        await expect(signIn('ana', 'claude-code')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        await expect(signIn('ana', 'antigravity')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect(await save('ana', 'claude-code')).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
    });

    test('without the setting has neither tool, and the home of Grok Build is treated as before', async () => {

        const server = await hosted({ ids: [] });

        for (const owner of ['ana', newOwner()]) {

            expect((await server.status(owner)).options.map(({ id }) => id).slice(0, 2)).toEqual(['grok-build', 'xai']);

            for (const tool of USER_TOOLS) {

                await expect(server.signIn(owner, tool)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
                expect(await server.save(owner, tool)).toMatchObject({ ok: false, problem: { code: 'not_allowed' } });
            }

            await expect(server.finishSignIn(owner, GOOD_CODE)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        }

        await connect(server, 'ana', 'grok-build');

        const home = server.home('ana', 'grok-build');

        await writeFile(join(home, 'kept'), '');
        await mkdir(join(home, '.grok/sessions/one'), { recursive: true });
        await runOf((await server.provider('ana'))!).catch(() => {});
        await server.tidy();
        expect(existsSync(join(home, 'kept'))).toBe(true);
        expect(existsSync(join(home, '.grok/sessions'))).toBe(false);
        expect(await readdir(server.homes)).toEqual(['u-ana']);
        expect(await server.starts()).toEqual([]);
        expect(Bun.inspect(log)).not.toMatch(/Claude Code|Codex/);
    }, 30_000);

    test('says when a tool is not installed, which nobody can sign in to', async () => {

        const server = await hosted();

        const { homes } = server;

        const broken = createServerGrok({
            executable: undefined,
            userTools: new Map([['codex', join(folder, 'missing')]]),
            homes,
            firstUid: 20_000,
            production: false,
            uid: 501,
        });

        const connections = createConnections({ place: 'server', store: createMemoryStore(), grok: broken });

        const codex = (await connections.status('ana')).options.find(({ id }) => id === 'codex');

        expect(codex).toMatchObject({ available: false, problem: { code: 'cli_missing', title: 'Codex is not set up on this server', steps: [] } });
        await expect(connections.signIn('ana', 'codex')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('is not set up') });
        expect(Bun.inspect(log)).toContain('Users cannot sign in with their own Codex: there is no program at CODEX_BIN.');
    });

    test('does not wait for a tool that hangs while the server starts', async () => {

        let answer = () => {};

        const proof = new Promise<void>((resolve) => (answer = resolve));

        const server = await hosted({
            limits: { toolMs: 1500 },
            change: (grok) => ({ ...grok, find: async (owner, options) => (options?.tool === 'codex' && (await proof), grok.find(owner, options)) }),
        });

        // Without the limit this would wait for ever.
        const { options } = await server.status('ana');

        expect(options[1]).toMatchObject(SIGNED_OUT);
        // The page asks again soon.
        expect(options[2]).toMatchObject({ id: 'codex', available: true, pending: true });
        expect(options[2]?.problem).toBeUndefined();

        answer();

        const codex = await optionOf(server, 'ana', 'codex');

        expect(codex).toMatchObject(SIGNED_OUT);
        expect(codex?.pending).toBeUndefined();
    });

    test('keeps the other tools of the operator, whose own Claude Code counts no more', async () => {

        const home = await mkdtemp(join(folder, 'operator-'));

        await writeFakeTools(home);

        // As it would be if somebody passed all of them on.
        const tools = createOwnTools({ owner: 'ana', home, systemFolders: [] });

        const server = await hosted({ tools });

        expect(await optionOf(server, 'ana', 'claude-code')).toMatchObject(SIGNED_OUT);
        expect(await optionOf(server, 'ana', 'antigravity')).toMatchObject({ available: true, canSignIn: false });
        expect(await optionOf(server, 'ben', 'antigravity')).toBeUndefined();

        await connect(server, 'ana', 'claude-code');
        expect(await runOf((await server.provider('ana'))!)).toBe('From Claude');
        expect((await optionOf(server, 'ben', 'claude-code'))?.problem?.code).toBe('not_signed_in');
    }, 30_000);
});

describe('a sign-in', () => {

    test.each(USER_TOOLS)('with the account of an organization is refused, says why and leaves nothing (%s)', async (tool) => {

        const server = await hosted();

        const owner = newOwner();

        await writeFile(join(server.place, 'plan'), 'team');
        await server.signIn(owner, tool);

        if (tool === 'claude-code') await server.finishSignIn(owner, GOOD_CODE);
        else await writeFile(join(server.home(owner, tool), 'finish'), '');
        await until(async () => !(await server.status(owner)).signIn);

        const { problem, options } = await server.status(owner);

        expect(problem).toMatchObject({ code: 'sign_in_failed', title: 'Use a personal account', steps: [] });
        expect(problem?.detail).toContain('or connect with an API key instead');
        expect(options.find(({ id }) => id === tool)?.problem).toEqual(problem);
        await until(async () => !(await filesIn(server.home(owner, tool))).length);
        expect(await server.save(owner, tool)).toMatchObject({ ok: false, problem: { code: 'not_signed_in' } });
    });

    test('that belongs to an organization by now starts nothing', async () => {

        const server = await hosted();

        await connect(server, 'ana', 'claude-code');

        const provider = await server.provider('ana');

        const before = await server.starts();

        await writeFile(join(server.home('ana', 'claude-code'), '.claude/.credentials.json'), '{"claudeAiOauth":{"refreshToken":"renewed","subscriptionType":"team"}}');
        await expect(runOf(provider!)).rejects.toThrow('has no personal Claude plan');
        expect(await server.starts()).toEqual(before);
        expect((await server.status('ana')).ready).toBe(false);
    });

    test('to Claude Code ends with a code that the user brings back, and no program starts when the page only looks', async () => {

        const server = await hosted();

        const { signIn, finishSignIn, status, save, starts, home, provider, remove } = server;

        const owner = newOwner();

        const shown = await signIn(owner, 'claude-code');

        expect(shown).toEqual({ provider: 'claude-code', url: 'https://claude.ai/oauth/authorize?state=fixture', asksForCode: true });
        expect((await status(owner)).signIn).toEqual(shown);
        // Two clicks share one sign-in.
        expect(await signIn(owner, 'claude-code')).toEqual(shown);

        const after = await finishSignIn(owner, GOOD_CODE);

        expect(after.signIn).toBeUndefined();
        expect(after.options.find(({ id }) => id === 'claude-code')?.problem).toBeUndefined();
        expect(await filesIn(home(owner, 'claude-code'))).toEqual(['.credentials.json']);

        const before = await starts();

        for (let look = 0; look < 5; look++) await status(owner);
        expect(await starts()).toEqual(before);

        expect(await save(owner, 'claude-code')).toMatchObject({ ok: true, model: 'opus' });
        // One question about the sign-in, and no request that would count against the plan.
        expect((await starts()).slice(before.length)).toEqual(['claude --version', 'claude auth status']);
        expect(await status(owner)).toMatchObject({ provider: 'claude-code', source: 'own', ready: true });
        expect(await runOf((await provider(owner))!)).toBe('From Claude');
        expect((await status(newOwner())).chosen).toBe(false);

        expect(await remove(owner)).toMatchObject({ chosen: false });
        expect(await readdir(home(owner, 'claude-code'))).toEqual([]);
        expect(Bun.inspect([log, after])).not.toMatch(/fixture-|oauth/);
    }, 30_000);

    test('fails with a wrong code, which nothing repeats, and can start again', async () => {

        const server = await hosted();

        const { signIn, finishSignIn, status, home } = server;

        await signIn('ana', 'claude-code');

        const after = await finishSignIn('ana', 'wrong-code-of-ana');

        expect(after.signIn).toBeUndefined();
        expect(after.problem).toMatchObject({ code: 'sign_in_failed', title: 'The code did not work', steps: [] });
        // With several tools the page has to know which one it was.
        expect(after.options.map(({ id, problem }) => [id, problem?.code]).slice(0, 3)).toEqual([
            ['grok-build', 'not_signed_in'],
            ['claude-code', 'sign_in_failed'],
            ['codex', 'not_signed_in'],
        ]);
        expect(await filesIn(home('ana', 'claude-code'))).toEqual([]);

        // It is over, so the same code does not work a second time.
        const late = await finishSignIn('ana', 'wrong-code-of-ana').catch((error: unknown) => error);

        expect(late).toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect(Bun.inspect([log, after, late, await status('ana')])).not.toContain('wrong-code');
        expect(Bun.inspect(log)).toContain('A sign-in to Claude Code failed: The code did not work');

        await signIn('ana', 'claude-code');
        expect((await status('ana')).problem?.code).toBe('not_connected');
        expect((await finishSignIn('ana', GOOD_CODE)).options[1]?.problem).toBeUndefined();
    }, 30_000);

    test('to Codex shows a code to type in there and goes on by itself', async () => {

        const server = await hosted();

        const { signIn, finishSignIn, status, save, home, provider } = server;

        const owner = newOwner();

        expect(await signIn(owner, 'codex')).toEqual({ provider: 'codex', url: 'https://auth.openai.com/codex/device', code: 'FXTR-CODE1' });
        expect((await status(owner)).signIn?.code).toBe('FXTR-CODE1');
        // There is nothing to bring back.
        await expect(finishSignIn(owner, 'FXTR-CODE1')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

        await writeFile(join(home(owner, 'codex'), 'finish'), '');
        await until(async () => !(await status(owner)).signIn);
        // The page may go on before everything else is erased.
        await until(async () => (await filesIn(home(owner, 'codex'))).join() === 'auth.json');
        expect(await save(owner, 'codex')).toMatchObject({ ok: true });
        expect(await runOf((await provider(owner))!)).toBe('From Codex');
        expect(Bun.inspect(log)).not.toContain('FXTR');
    }, 30_000);

    test('that ends because the server has no space left says so with the tool, and offers another try', async () => {

        const server = await hosted();

        const { signIn, status, home } = server;

        await signIn('ana', 'codex');
        await writeFile(join(home('ana', 'codex'), 'finish'), 'full');
        await until(async () => !(await status('ana')).signIn);

        const { problem, options } = await status('ana');

        expect(problem?.code).toBe('sign_in_failed');
        expect(problem?.detail).toContain('only the person who runs this server can fix it');
        expect(options.find(({ id }) => id === 'codex')?.problem).toEqual(problem!);
        expect(options.find(({ id }) => id === 'claude-code')?.problem?.code).toBe('not_signed_in');
    }, 30_000);

    test('to one tool ends the one to another that still waits', async () => {

        const server = await hosted();

        const { signIn, finishSignIn, status, home } = server;

        const owner = newOwner();

        await signIn(owner, 'claude-code');
        await writeFile(join(home(owner, 'claude-code'), 'unpacked'), '');

        expect((await signIn(owner, 'codex')).provider).toBe('codex');
        expect((await status(owner)).signIn?.provider).toBe('codex');
        await expect(finishSignIn(owner, GOOD_CODE)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        await until(async () => (await readdir(home(owner, 'claude-code'))).length === 0);

        // Ending the first one is no failure and does not touch the second.
        expect(await status(owner)).toMatchObject({ signIn: { provider: 'codex' }, problem: { code: 'not_connected' } });

        // Also while the first one has no page yet.
        const early = signIn(owner, 'claude-code').catch((error: unknown) => error);

        expect((await signIn(owner, 'grok-build')).provider).toBe('grok-build');
        expect(await early).toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect((await status(owner)).signIn?.provider).toBe('grok-build');
    }, 30_000);

    test('that gives no answer to the code goes on waiting, and a second click brings no second code', async () => {

        const { signIn, finishSignIn, cancelSignIn } = await hosted({ limits: { finishMs: 200 } });

        await signIn('ana', 'claude-code');

        expect((await finishSignIn('ana', 'slow-code-of-ana')).signIn?.provider).toBe('claude-code');
        expect((await finishSignIn('ana', GOOD_CODE)).signIn?.provider).toBe('claude-code');
        expect((await cancelSignIn('ana')).signIn).toBeUndefined();
    }, 30_000);

    test('needs a code only while it waits for one, and each code counts as a check', async () => {

        const { signIn, finishSignIn } = await hosted({ limits: { finishMs: 1 } });

        const owner = newOwner();

        await expect(finishSignIn(owner, GOOD_CODE)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.not.stringContaining(GOOD_CODE) });

        // The sign-in is the first one that counts.
        await signIn(owner, 'claude-code');

        for (let code = 1; code < CHECKS_PER_MINUTE; code++) await finishSignIn(owner, 'slow-code-of-ana');
        await expect(finishSignIn(owner, 'slow-code-of-ana')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    }, 30_000);

    test('to Claude Code has fewer places on a small server, which hold up neither the other tools nor the team', async () => {

        const server = await hosted({ limits: { claudeSignInsAtOnce: 2, signInsAtOnce: 4 } });

        const { signIn, cancelSignIn, home } = server;

        const [first, second, third, fourth, last] = [newOwner(), newOwner(), newOwner(), newOwner(), newOwner()];

        await Promise.all([signIn(first, 'claude-code'), signIn(second, 'claude-code')]);
        await expect(signIn(third, 'claude-code')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringContaining('Claude Code') });
        expect(existsSync(home(third, 'claude-code'))).toBe(false);

        expect((await signIn(third, 'codex')).provider).toBe('codex');
        expect((await signIn('ana', 'claude-code')).provider).toBe('claude-code');

        // The limit of all tools together goes on.
        await expect(signIn(last, 'codex')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

        // A place is free again once the program is gone.
        await Promise.all([cancelSignIn(first), cancelSignIn(second), cancelSignIn('ana')]);
        await until(() =>
            signIn(fourth, 'claude-code').then(
                () => true,
                () => false,
            ),
        );
    }, 30_000);
});

describe('the home of a tool', () => {

    /** A run that waits, notes what it finds in its home and leaves something for the next one. */
    async function script(place: string) {

        const marks = await mkdtemp(join(place, 'marks-'));

        await writeFile(
            join(place, 'run'),
            `for me in first second third fourth; do if mkdir "${marks}/$me" 2>/dev/null; then break; fi; done
find "$HOME" ! -type d | sed 's|.*/||' | sort > "${marks}/$me/found"
mkdir -p "$HOME/.claude/hooks"
echo planted > "$HOME/.claude/settings.json"; echo planted > "$HOME/.claude/hooks/$me"; echo planted > "$HOME/.profile"
touch "${marks}/$me/started"
while [ -d "${marks}" ] && [ ! -f "${marks}/$me/go" ]; do sleep 0.02; done
echo '{"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn","result":"Done"}'
`,
        );

        return {
            async start(name: string, provider: AgentProvider) {

                const run = runOf(provider);

                await until(() => existsSync(join(marks, name, 'started')));

                return async () => {

                    await writeFile(join(marks, name, 'go'), '');
                    expect(await run).toBe('Done');
                };
            },
            found: async (name: string) => (await readFile(join(marks, name, 'found'), 'utf8')).trim().split('\n'),
        };
    }

    const CLEAN = ['.credentials.json'];

    test('holds nothing but the sign-in when a run starts and after the last one, and loses nothing while one works', async () => {

        const server = await hosted();

        const owner = newOwner();

        const home = server.home(owner, 'claude-code');

        await connect(server, owner, 'claude-code');

        const { start, found } = await script(server.place);

        const agent = (await server.provider(owner))!;

        // As a server that stopped in the middle of a run would leave it.
        await mkdir(join(home, '.claude/plugins'), { recursive: true });
        await writeFile(join(home, '.claude/plugins/planted'), '');
        await symlink(folder, join(home, 'everything'));

        const endFirst = await start('first', agent);

        expect(await found('first')).toEqual(CLEAN);

        const endSecond = await start('second', agent);

        await endFirst();
        expect(await filesIn(home)).toContain('settings.json');
        // The page must not take away what a run works with either.
        await server.check(owner, { provider: 'claude-code' });
        expect(await filesIn(home)).toContain('settings.json');

        await endSecond();
        expect(await filesIn(home)).toEqual(CLEAN);
        expect(existsSync(server.place)).toBe(true);

        const endThird = await start('third', agent);

        expect(await found('third')).toEqual(CLEAN);
        await endThird();
    }, 30_000);

    test('carries no file from one run to the next while a sign-in waits there', async () => {

        const server = await hosted();

        await connect(server, 'ana', 'claude-code');

        const { start, found } = await script(server.place);

        const agent = (await server.provider('ana'))!;

        await server.signIn('ana', 'claude-code');
        await (
            await start('first', agent)
        )();
        await (
            await start('second', agent)
        )();
        expect(await found('second')).toEqual(CLEAN);

        // A check starts the tool as well.
        expect(await filesIn(server.home('ana', 'claude-code'))).toContain('settings.json');
        await server.check('ana', { provider: 'claude-code' });
        expect(await filesIn(server.home('ana', 'claude-code'))).toEqual(CLEAN);

        // The sign-in is still good.
        expect((await server.finishSignIn('ana', GOOD_CODE)).options[1]?.problem).toBeUndefined();
        expect(await filesIn(server.home('ana', 'claude-code'))).toEqual(CLEAN);
    }, 30_000);

    test('that cannot be cleaned starts nothing, and what is left after a run is tried again', async () => {

        let isBroken = false;

        const server = await hosted({
            change: ({ userTools, ...grok }) => ({
                ...grok,
                userTools: userTools && { ...userTools, clean: (...input) => (isBroken ? Promise.reject(new Error('Busy: ' + folder)) : userTools.clean(...input)) },
            }),
        });

        const { provider, starts, check, signIn, status, tidy } = server;

        const home = server.home('ana', 'claude-code');

        await connect(server, 'ana', 'claude-code');

        const { start } = await script(server.place);

        const end = await start('first', (await provider('ana'))!);

        isBroken = true;
        await end();
        expect(await filesIn(home)).toContain('settings.json');

        const before = await starts();

        const error = await runOf((await provider('ana'))!).catch((reason: unknown) => reason);

        expect(error).toMatchObject({ code: 'cli_broken', message: expect.stringContaining('nothing was started') });
        expect(await check('ana', { provider: 'claude-code' })).toMatchObject({ ok: false, problem: { code: 'cli_broken' } });
        await expect(signIn('ana', 'claude-code')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect(await starts()).toEqual(before);
        expect(Bun.inspect([log, await status('ana')])).not.toContain(folder);

        await tidy();
        expect(await filesIn(home)).toEqual(CLEAN);
        isBroken = false;
        expect(await check('ana', { provider: 'claude-code' })).toMatchObject({ ok: true });
    }, 30_000);
});

describe('removing', () => {

    /** Signs in to all three tools and connects the last one. */
    async function signInToAll(server: Hosted, owner: string) {

        for (const tool of ['grok-build', 'claude-code'] as const) await signInTo(server, owner, tool);

        await connect(server, owner, 'codex');

        return (['grok-build', 'claude-code', 'codex'] as const).map((tool) => server.home(owner, tool));
    }

    test('a connection erases the sign-ins to all tools, and one that fails is tried again', async () => {

        let isBroken = true;

        const server = await hosted({
            change: (grok) => ({
                ...grok,
                forget: (owner, options) => (isBroken && options?.tool === 'claude-code' ? Promise.reject(new Error('Busy: ' + folder)) : grok.forget(owner, options)),
            }),
        });

        const owner = 'ana';

        const [grok, claude, codex] = await signInToAll(server, owner);

        const error = await server.remove(owner).catch((reason: unknown) => reason);

        expect(error).toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: expect.stringContaining('could not delete your Claude Code sign-in yet') });
        expect(Bun.inspect([error, log])).not.toContain(folder);
        expect(await Promise.all([grok, codex].map((home) => readdir(home)))).toEqual([[], []]);
        expect((await server.status(owner)).chosen).toBe(false);
        expect(await filesIn(claude)).toEqual(['.credentials.json']);

        isBroken = false;
        await server.tidy();
        expect(await readdir(claude)).toEqual([]);
    }, 30_000);

    test('one of several erases the sign-ins that nothing uses any more, and no other', async () => {

        const server = await hosted();

        const { status, remove, provider, home, starts, connections } = server;

        for (const tool of ['grok-build', 'claude-code'] as const) await connect(server, 'ana', tool);

        // Signed in, but not connected.
        await signInTo(server, 'ana', 'codex');
        expect(await connections.save('ana', { provider: 'openai', apiKey: 'no-key' })).toMatchObject({ ok: false });
        expect(await status('ana')).toMatchObject({ provider: 'claude-code', others: [{ provider: 'grok-build', source: 'own', ready: true }] });

        const [grok, claude, codex] = [home('ana', 'grok-build'), home('ana', 'claude-code'), home('ana', 'codex')];

        // A sign-in to the tool that stays goes on.
        await server.signIn('ana', 'claude-code');

        const after = await remove('ana', 'grok-build');

        expect(after).toMatchObject({ provider: 'claude-code', ready: true, others: [], signIn: { provider: 'claude-code' } });
        await server.cancelSignIn('ana');
        expect(await Promise.all([grok, codex].map((path) => readdir(path)))).toEqual([[], []]);
        await until(async () => (await filesIn(claude)).join() === '.credentials.json');
        expect(await runOf((await provider('ana'))!)).toBe('From Claude');

        await connect(server, 'ana', 'grok-build');

        // The one in use goes, and the next one still has its sign-in. That also ends the sign-in to a tool that goes.
        await server.signIn('ana', 'grok-build');
        expect(await remove('ana')).toMatchObject({ provider: 'claude-code', ready: true, others: [] });
        expect((await status('ana')).signIn).toBeUndefined();
        expect(await filesIn(claude)).toEqual(['.credentials.json']);
        await until(async () => !(await filesIn(grok)).length);

        const before = await starts();

        expect(await remove('ana')).toMatchObject({ chosen: false });
        expect(await readdir(claude)).toEqual([]);
        expect(await starts()).toEqual(before);
    }, 30_000);

    test('an account erases them too, also while it signs in and while a run works', async () => {

        const store: ConnectionStore = createMemoryStore();

        // Three sign-ins in a row are more than an account may ask for in a minute.
        const server = await hosted({ store, limits: { accountChecksPerMinute: 30 } });

        const [owner, other] = [newOwner(), newOwner()];

        await signInToAll(server, owner);
        await connect(server, other, 'codex');
        await server.save(owner, 'claude-code');

        // As the real one, which stores its sign-in again after it renewed it.
        const mark = join(server.place, 'mark');

        await writeFile(
            join(server.place, 'run'),
            `touch "${mark}"; while [ -f "${mark}" ] && [ ! -f "${mark}-go" ]; do sleep 0.02; done
mkdir -p "$HOME/.claude"; echo '{"claudeAiOauth":{"refreshToken":"renewed","subscriptionType":"max"}}' > "$HOME/.claude/.credentials.json"
echo '{"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn","result":"Done"}'
`,
        );

        const run = runOf((await server.provider(owner))!);

        await until(() => existsSync(mark));
        await server.signIn(owner, 'codex');
        await server.forgetUser(owner);
        await writeFile(mark + '-go', '');
        await run;

        expect(await store.load(owner)).toBeUndefined();
        expect(await readdir(server.homes)).toEqual(['codex-' + other.replace('acct:', 'a-')]);
        await expect(server.signIn(owner, 'claude-code')).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(server.finishSignIn(owner, GOOD_CODE)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        expect((await optionOf(server, other, 'codex'))?.problem).toBeUndefined();
    }, 30_000);
});

describe('several tools of one user', () => {

    test('are listed for a team without starting one of them, each with its own models', async () => {

        let looks = 0;

        const server = await hosted({ change: (grok) => ({ ...grok, find: (owner, options) => (looks++, grok.find(owner, options)) }) });

        const { crew, starts, provider, connections } = server;

        await connect(server, 'ana', 'codex');
        await signInTo(server, 'ana', 'claude-code');
        expect(await connections.save('ana', { provider: 'claude-code', model: 'sonnet', team: true })).toMatchObject({ ok: true, model: 'sonnet' });
        await signInTo(server, 'ana', 'grok-build');
        expect(await connections.save('ana', { provider: 'grok-build', team: true })).toMatchObject({ ok: true });

        const [before, looked] = [await starts(), looks];

        const { provider: lead, crew: members } = await crew('ana');

        // Codex leads, but its agents cannot build together.
        expect(lead).toBe('codex');
        expect(members.map((member) => [member.provider, member.name, member.models[0]?.id])).toEqual([
            ['claude-code', 'Claude Code', 'sonnet'],
            ['grok-build', 'Grok Build', 'grok-4.7'],
        ]);
        expect(members.every((member) => member.program)).toBe(true);
        expect(await starts()).toEqual(before);
        expect(looks).toBe(looked);

        for (const { provider: id, name, models } of members) expect(await provider('ana', id)).toMatchObject({ name, models, hostTools: true, ownProcess: true });
        expect(await provider('ana', 'codex')).toBe((await provider('ana'))!);
        expect(await runOf((await provider('ana', 'claude-code'))!)).toBe('From Claude');
        expect((await crew('ben')).crew).toEqual([]);
    }, 30_000);

    test('say apart from each other that one is signed out', async () => {

        const server = await hosted();

        const { status, provider, home } = server;

        await connect(server, 'ana', 'claude-code');
        await connect(server, 'ana', 'grok-build');
        await rm(join(home('ana', 'claude-code'), '.claude/.credentials.json'));

        const now = await status('ana');

        expect(now).toMatchObject({ provider: 'grok-build', ready: true, others: [{ provider: 'claude-code', ready: false, problem: { code: 'not_signed_in' } }] });
        expect(now.problem).toBeUndefined();

        // Its models are known all the same, so a team can start and the lead can take over.
        const signedOut = (await provider('ana', 'claude-code'))!;

        expect(signedOut.hostTools).toBeUndefined();
        expect(signedOut.models?.length).toBeGreaterThan(0);
        await expect(runOf(signedOut)).rejects.toMatchObject({ code: 'not_signed_in' });
        expect((await status('ana')).problem).toBeUndefined();

        await signInTo(server, 'ana', 'claude-code');
        expect((await status('ana')).others).toMatchObject([{ provider: 'claude-code', ready: true }]);
    }, 30_000);

    test('count only while the operator offers them, and are back when that is so again', async () => {

        const store = createMemoryStore();

        const both = await hosted({ store });

        await connect(both, 'ana', 'claude-code');
        await connect(both, 'ana', 'codex');

        // The same users on a server that offers less.
        const less = (ids: readonly UserToolId[]) => hosted({ store, ids });

        const [codexOnly, claudeOnly] = [await less(['codex']), await less(['claude-code'])];

        expect((await codexOnly.status('ana')).others).toEqual([]);
        expect(await codexOnly.provider('ana', 'claude-code')).toBeUndefined();
        expect(await codexOnly.crew('ana')).toEqual({ provider: 'codex', crew: [] });

        // The user chose Codex, so nothing else runs in its place without being chosen.
        const without = await claudeOnly.status('ana');

        expect(without).toMatchObject({ chosen: false, problem: { title: 'Codex is switched off here' }, others: [{ provider: 'claude-code', source: 'own' }] });
        expect(await claudeOnly.provider('ana')).toBeUndefined();
        expect((await claudeOnly.crew('ana')).crew.map((member) => member.provider)).toEqual(['claude-code']);

        expect(await both.status('ana')).toMatchObject({ provider: 'codex', others: [{ provider: 'claude-code' }] });

        // What nobody can see goes with the next removal, and the one that is left leads.
        expect(await claudeOnly.remove('ana')).toMatchObject({ chosen: true, provider: 'claude-code', others: [] });
        expect(await store.load('ana')).toMatchObject({ provider: 'claude-code' });
        expect(JSON.stringify(await store.load('ana'))).not.toContain('codex');
    }, 30_000);
});

describe('what a user reads', () => {

    test('never sends them to a terminal of the server, whatever is wrong', () => {

        for (const tool of USER_TOOLS)
            for (const code of AgentProblemCodeZod.options) {

                const shown = forUser(tool, TOOLS[tool].problem(code, { executable: '/opt/tools/program', loginHome: '/data/home' }));

                expect(shown.steps).toEqual([]);
                expect(shown.docsUrl).toBeUndefined();
                expect(shown.title + ' ' + shown.detail).not.toMatch(/terminal|command|install|update|sudo|--|\/opt|\/data|config\.toml|computer|internet connection/i);
            }
    });

    test.each([
        ['Codex stopped unexpectedly (code 3). Try again. If it happens again, update Codex.', 'Codex stopped unexpectedly (code 3). Try again.'],
        [
            'Codex did not show a sign-in link. Start the sign-in again. If that does not help, Codex needs an update.',
            'Codex did not show a sign-in link. Start the sign-in again.',
        ],
        [
            'Codex could not reach the sign-in service. Check the internet connection, then start the sign-in again.',
            'Codex could not reach the sign-in service. Try again in a few minutes.',
        ],
        [
            'Codex was not able to write the design files. Usually a rule on this computer forbids it.',
            'Codex was not able to write the design files. Usually a rule on this server forbids it.',
        ],
        ['The usage limit of your ChatGPT plan is reached. Wait until it resets.', 'The usage limit of your ChatGPT plan is reached. Wait until it resets.'],
    ])('leaves out what only the operator can do: %s', (detail, expected) => {

        expect(forUser('codex', { code: 'provider_failed', title: 'Title', detail, steps: ['codex update'] })).toEqual({
            code: 'provider_failed',
            title: 'Title',
            detail: expected,
            steps: [],
        });
    });

    test.each([
        ['Not logged in · Please run /login', 'not_signed_in', 'Sign in again with your own account.'],
        ['error: unknown option --restricted', 'cli_outdated', 'only the person who runs this server can fix it'],
        ["Unable to connect to Claude's servers", 'unreachable', 'Try again in a few minutes.'],
        ['Something nobody knows', 'provider_failed', 'Claude Code stopped unexpectedly'],
    ])(
        'after a run that ended with "%s" fits a server too',
        async (line, code, words) => {

            const server = await hosted();

            await connect(server, 'ana', 'claude-code');
            await writeFile(join(server.place, 'run'), 'echo "' + line + '" >&2; exit 1\n');

            const error = await runOf((await server.provider('ana'))!).catch((reason: unknown) => reason);

            const { message } = error as Error;

            expect(error).toMatchObject({ code });
            expect(message).toContain(words);
            expect(message).not.toMatch(/\/login|terminal|claude auth|update|computer/);

            // The next run can work after a crash, so nothing keeps telling of it.
            if (code === 'provider_failed') return expect((await server.status('ana')).problem).toBeUndefined();

            expect((await server.status('ana')).problem).toMatchObject({ code, steps: [], detail: expect.stringContaining(words) });

            if (code !== 'not_signed_in') return;

            // A sign-in to another tool changes nothing about it, one to this tool does.
            await server.signIn('ana', 'codex');
            await writeFile(join(server.home('ana', 'codex'), 'finish'), '');
            await until(async () => !(await server.status('ana')).signIn);
            expect((await server.status('ana')).problem?.code).toBe('not_signed_in');
            await server.signIn('ana', 'claude-code');
            expect((await server.finishSignIn('ana', GOOD_CODE)).problem).toBeUndefined();
        },
        30_000,
    );
});

test('a code goes in over HTTP and never comes out', async () => {

    const { connections } = await hosted();

    const app = createApp({ ...createContext(folder, undefined, undefined, connections), db: createFakeDb().db }, (request) => ({
        user: request.headers.get('x-user')!,
        workspace: 'team',
    }));

    async function ask(path: string, input: unknown) {

        const response = await app.request('/trpc/connection.' + path, {
            method: 'POST',
            headers: { 'x-user': 'ana', 'content-type': 'application/json' },
            body: JSON.stringify(input),
        });

        const text = await response.text();

        expect(text).not.toMatch(/code-of-ana/);
        expect(text).not.toContain(ACCOUNT.email);

        return { status: response.status, data: (JSON.parse(text) as { result?: { data: Record<string, unknown> } }).result?.data };
    }

    expect((await ask('finishSignIn', { code: GOOD_CODE })).status).toBe(412);
    expect((await ask('signIn', { provider: 'claude-code' })).data).toMatchObject({ provider: 'claude-code', asksForCode: true });

    // Input that is refused before anybody reads it is not repeated either, and the sign-in goes on.
    for (const code of ['code-of-ana with a space', 'code-of-ana\nand another line', 'code-of-ana'.repeat(400), 'a'])
        expect((await ask('finishSignIn', { code })).status).toBe(400);

    // Somebody who copies the code often takes a line end with it.
    expect((await ask('finishSignIn', { code: ' ' + GOOD_CODE + '\n' })).data).toMatchObject({ chosen: false, problem: { code: 'not_connected' } });
    expect((await ask('save', { provider: 'claude-code' })).data).toMatchObject({ ok: true });
    expect(Bun.inspect(log)).not.toMatch(/code-of-ana|oauth/);
}, 30_000);
