import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { createAuth } from './auth.ts';
import { $$designs } from './designs.ts';
import { createHttpHandler, type HttpOptions } from './http.ts';
import { openLocalDb } from './local-db.ts';
import { createLocalSignIn, openLocalAccount, readAgentEnv, readCliEnv } from './local-mode.ts';
import { createPlaces } from './places.ts';

const folder = await mkdtemp(join(tmpdir(), 'local-mode-'));

afterAll(() => rm(folder, { recursive: true, force: true }));

const auth = createAuth({ ALLOWED_USERS: 'local:' + (await Bun.password.hash('correct horse battery')), SESSION_SECRET: 's'.repeat(40) })!;

const options = { app: { fetch: () => new Response('app') }, root: folder, sandbox: {} as HttpOptions['sandbox'], places: createPlaces(), auth, production: false };

/** Every file an entry point loads, and every package those files import. */
async function importsOf(entry: string) {

    const files = new Set<string>();

    const packages = new Set<string>();

    const transpiler = new Bun.Transpiler({ loader: 'ts' });

    async function visit(file: string) {

        if (files.has(file)) return;

        files.add(file);

        for (const { path } of transpiler.scanImports(await Bun.file(file).text())) {

            if (path.startsWith('.')) await visit(resolve(dirname(file), path));
            else packages.add(path);
        }
    }

    await visit(join(import.meta.dir, entry));

    return { files: [...files].map((file) => file.slice(import.meta.dir.length + 1)), packages: [...packages] };
}

describe('local sign-in', () => {

    function ask({
        method = 'POST',
        host = 'localhost:5175',
        peer = '127.0.0.1',
        headers = {},
    }: { method?: string; host?: string; peer?: string; headers?: Record<string, string> } = {}) {

        const extraSignIn = createLocalSignIn({ auth, username: 'local', nodeEnv: 'development', hostname: '127.0.0.1' });

        return createHttpHandler({ ...options, extraSignIn }).then((handle) =>
            handle(new Request('http://' + host + '/auth/local', { method, headers: { host, ...(method === 'POST' ? { origin: 'http://' + host } : {}), ...headers } }), peer),
        );
    }

    test('signs in with one request on this computer', async () => {

        expect(await (await ask({ method: 'GET' })).json()).toEqual({ available: true });

        for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {

            const response = await ask({ peer });

            expect(response.status).toBe(200);

            const cookie = response.headers.get('set-cookie')!.split(';')[0]!;

            expect(auth.readSession(new Request('http://x', { headers: { cookie } }))?.username).toBe('local');
        }

        // The Vite proxy reports where it was called from.
        expect((await ask({ headers: { 'x-forwarded-for': '::1' } })).status).toBe(200);
    });

    test('does not exist for other hosts, peers or proxies', async () => {

        const refused: Parameters<typeof ask>[0][] = [
            { host: 'app.example.com' },
            { host: '192.168.1.20:5175' },
            { host: 'localhost.evil.example' },
            { host: 'localhost@evil.example' },
            { peer: '192.168.1.20' },
            { peer: '10.0.0.1' },
            { headers: { 'x-forwarded-for': '192.168.1.20' } },
            { headers: { 'x-forwarded-for': '127.0.0.1, 192.168.1.20' } },
            { headers: { 'x-real-ip': '203.0.113.5' } },
            { headers: { forwarded: 'for=203.0.113.5' } },
        ];

        for (const request of refused) {

            for (const method of ['GET', 'POST']) {

                const response = await ask({ ...request, method });

                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.headers.get('set-cookie')).toBeNull();
            }
        }

        const handle = await createHttpHandler({ ...options, extraSignIn: createLocalSignIn({ auth, username: 'local', nodeEnv: undefined, hostname: '127.0.0.1' }) });

        // No known peer address, and another site open in the same browser.
        expect((await handle(new Request('http://localhost/auth/local', { method: 'POST', headers: { host: 'localhost' } }))).status).toBe(404);
        expect((await ask({ headers: { origin: 'https://evil.example' } })).status).toBe(403);
    });

    test('cannot be made in production or on a public address', () => {

        expect(() => createLocalSignIn({ auth, username: 'local', nodeEnv: 'production', hostname: '127.0.0.1' })).toThrow('production');
        expect(() => createLocalSignIn({ auth, username: 'local', nodeEnv: 'development', hostname: '0.0.0.0' })).toThrow('this computer only');
        expect(() => createLocalSignIn({ auth, username: 'local', nodeEnv: 'development', hostname: 'localhost.example' })).toThrow();
    });

    test('is missing without the local entry point', async () => {

        const handle = await createHttpHandler(options);

        for (const method of ['GET', 'POST'])
            expect((await handle(new Request('http://localhost:3001/auth/local', { method, headers: { host: 'localhost:3001' } }), '127.0.0.1')).status).toBe(404);
    });
});

describe('entry points', () => {

    test('main.ts neither loads nor offers the local mode', async () => {

        const { files, packages } = await importsOf('main.ts');

        expect(files).toContain('http.ts');
        expect(files).toContain('db.ts');
        expect(packages).toContain('mongoose');
        expect(files.filter((file) => file.startsWith('local') || file.startsWith('demo') || file.startsWith('memory'))).toEqual([]);
        expect(await Bun.file(join(import.meta.dir, 'main.ts')).text()).not.toContain('extraSignIn');
    });

    test('local.ts loads no database driver, so it cannot connect anywhere', async () => {

        const { files, packages } = await importsOf('local.ts');

        expect(files).toContain('local-mode.ts');
        expect(files).not.toContain('db.ts');
        expect(files).not.toContain('main.ts');
        expect(files).not.toContain('config.ts');
        expect(packages.filter((name) => name.startsWith('mongo'))).toEqual([]);
    });

    test('local.ts refuses to start in production', async () => {

        const child = Bun.spawn(['bun', join(import.meta.dir, 'local.ts')], {
            cwd: folder,
            env: { PATH: process.env.PATH, NODE_ENV: 'production' },
            stdout: 'pipe',
            stderr: 'pipe',
        });

        expect(await child.exited).toBe(1);
        expect(await new Response(child.stderr).text()).toContain('must not run in production');
    });

    test('the demo, which has no sign-in, refuses to start in production or for other computers', async () => {

        const attempts = [
            { env: { NODE_ENV: 'production' }, reason: 'must not run in production' },
            { env: { HOST: '0.0.0.0' }, reason: 'runs only on this computer' },
            { env: { HOST: 'example.com' }, reason: 'runs only on this computer' },
        ];

        for (const { env, reason } of attempts) {

            const child = Bun.spawn(['bun', join(import.meta.dir, 'local.ts'), '--demo'], { cwd: folder, env: { PATH: process.env.PATH, ...env }, stdout: 'pipe', stderr: 'pipe' });

            expect(await child.exited).toBe(1);
            expect(await new Response(child.stderr).text()).toContain(reason);
        }
    });
});

describe('agent settings', () => {

    test('of the demo are only where the command line tool is', () => {

        const shell = { AGENT_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'key', XAI_API_KEY: 'key', GROK_BIN: '/shell/grok', PATH: '/bin', MONGODB_URI: 'mongodb://x' };

        expect(readCliEnv(shell, 'GROK_LOGIN_HOME=/file/home\nGROK_BIN=/file/grok\nGROK_MODEL=model')).toEqual({
            GROK_BIN: '/shell/grok',
            GROK_LOGIN_HOME: '/file/home',
            PATH: '/bin',
        });
        expect(readCliEnv({ PATH: '/bin' }, undefined)).toEqual({ PATH: '/bin' });
    });

    test('take only agent variables, the shell first, and never the database address', () => {

        const env = readAgentEnv(
            { MONGODB_URI: 'mongodb://shell', CLAUDE_MODEL: 'from-shell' },
            'MONGODB_URI=mongodb://file\nALLOWED_USERS=x\nANTHROPIC_API_KEY=test-key\nCLAUDE_MODEL=from-file\n',
        );

        expect(env).toEqual({ ANTHROPIC_API_KEY: 'test-key', CLAUDE_MODEL: 'from-shell', AGENT_PROVIDER: 'claude' });
    });

    test('fall back to the demo provider without credentials', () => {

        expect(readAgentEnv({}, undefined)).toEqual({ AGENT_PROVIDER: 'demo' });
        expect(readAgentEnv({}, 'ANTHROPIC_API_KEY=\n')).toEqual({ AGENT_PROVIDER: 'demo' });
        expect(readAgentEnv({ AGENT_PROVIDER: 'claude' }, undefined).AGENT_PROVIDER).toBe('demo');
        expect(readAgentEnv({ AGENT_PROVIDER: 'grok', GROK_BIN: '/bin/grok' }, undefined).AGENT_PROVIDER).toBe('demo');
        expect(readAgentEnv({ AGENT_PROVIDER: 'grok', GROK_BIN: '/bin/grok', GROK_LOGIN_HOME: '/home' }, undefined).AGENT_PROVIDER).toBe('grok');
        expect(readAgentEnv({ AGENT_PROVIDER: 'demo' }, 'ANTHROPIC_API_KEY=test-key').AGENT_PROVIDER).toBe('demo');
        expect(readAgentEnv({ AGENT_PROVIDER: 'disabled' }, undefined).AGENT_PROVIDER).toBe('disabled');
    });
});

describe('local data', () => {

    test('the account is random, private to the user and stays the same', async () => {

        const file = join(folder, 'one', 'account.json');

        const account = openLocalAccount(file);

        expect(account.password.length).toBeGreaterThanOrEqual(24);
        expect(openLocalAccount(file)).toEqual(account);
        expect(openLocalAccount(join(folder, 'two', 'account.json')).password).not.toBe(account.password);
        expect((await stat(file)).mode & 0o777).toBe(0o600);
    });

    test('designs survive a restart, dates included', async () => {

        const file = join(folder, 'data.json');

        const first = openLocalDb(file);

        const design = await $$designs.create({ db: first.db, workspace: 'team', name: 'Rover' });

        await first.close();
        expect(await readFile(file, 'utf8')).toContain('$date');
        expect(existsSync(file + '.tmp')).toBe(false);

        const second = openLocalDb(file);

        expect(await $$designs.list({ db: second.db, workspace: 'team' })).toEqual([design]);
        expect(await $$designs.nextSeq({ db: second.db, designId: design.id })).toBe(1);

        // Without closing, a write still reaches the file shortly after.
        await Bun.sleep(400);
        expect(await readFile(file, 'utf8')).toContain('"messageSeq": 1');
    });

    test('sign-outs work in memory as in MongoDB: upsert, expiry filter and delete', async () => {

        const { db } = openLocalDb(join(folder, 'revocations.json'));

        const revocations = db.collection<{ _id: string; expiresAt: Date }>('auth_revocations');

        await revocations.updateOne({ _id: 'old' }, { $set: { expiresAt: new Date(Date.now() - 1000) } }, { upsert: true });
        await revocations.updateOne({ _id: 'new' }, { $set: { expiresAt: new Date(Date.now() + 1000) } }, { upsert: true });

        expect((await revocations.find({ expiresAt: { $gt: new Date() } }).toArray()).map((entry) => entry._id)).toEqual(['new']);
        expect((await revocations.deleteOne({ _id: 'new' })).deletedCount).toBe(1);
        expect((await revocations.deleteOne({ _id: 'new' })).deletedCount).toBe(0);
    });
});
