import { existsSync } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { createAuth, type Auth } from './auth.ts';
import { $$designs } from './designs.ts';
import { closeToOthers, createHttpHandler, whileSignedIn, type HttpOptions } from './http.ts';
import { createApp, createContext } from './index.ts';
import { createMemoryDb } from './memory-db.ts';
import { createPlaces } from './places.ts';

const webDist = await mkdtemp(join(tmpdir(), 'web-dist-'));

await writeFile(join(webDist, 'index.html'), '<title>App</title><script>start()</script>');

afterAll(() => rm(webDist, { recursive: true, force: true }));

const auth = createAuth({ ALLOWED_USERS: 'ana:' + (await Bun.password.hash('correct horse battery')), SESSION_SECRET: 's'.repeat(40) })!;

function handler(options: Partial<HttpOptions> = {}) {

    return createHttpHandler({
        app: { fetch: () => new Response('app') },
        root: '/nowhere',
        sandbox: {} as HttpOptions['sandbox'],
        places: createPlaces(),
        auth,
        webDist,
        production: true,
        ...options,
    });
}

describe('http', () => {

    test('serves the built app with the security headers', async () => {

        const response = await (await handler())(new Request('http://app.example.com/designs/1'));

        expect(await response.text()).toContain('<title>App</title>');
        expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
        expect(response.headers.get('x-frame-options')).toBe('DENY');
        expect(response.headers.get('cache-control')).toBeNull();

        // Voice input needs the microphone, on this site only.
        expect(response.headers.get('permissions-policy')).toContain('microphone=(self)');

        const policy = response.headers.get('content-security-policy')!;

        expect(policy).toContain(`script-src 'self' 'sha256-${new Bun.CryptoHasher('sha256').update('start()').digest('base64')}'`);
        expect(policy).toContain("frame-ancestors 'none'");
    });

    test('keeps the API and exports behind the sign-in', async () => {

        const handle = await handler();

        for (const path of ['/trpc/design.list', '/export']) {

            const response = await handle(new Request('http://app.example.com' + path));

            expect(response.status).toBe(401);
            expect(response.headers.get('cache-control')).toBe('no-store');
        }

        expect(await (await handle(new Request('http://app.example.com/health'))).text()).toBe('app');

        // Railway asks under its own host name, without a cookie, before it switches to a new version.
        const health = await handle(new Request('http://healthcheck.railway.app/health', { headers: { host: 'healthcheck.railway.app' } }));

        expect(health.status).toBe(200);
    });

    test('a live stream ends soon after its session does, however its address is written', async () => {

        const root = await mkdtemp(join(tmpdir(), 'http-'));

        const db = createMemoryDb().db;

        const { id: designId } = await $$designs.create({ db, workspace: 'team' });

        const experimentId = crypto.randomUUID();

        await $$designs.reserveExperiment({ db, designId, experimentId });

        const app = createApp({ ...createContext(root), db }, () => ({ user: 'ana', workspace: 'team' }));

        for (const path of ['agent.events', 'agent.events/', '%61gent.events']) {

            let open = true;

            const guard = { readSession: () => (open ? {} : undefined) } as unknown as Auth;

            const request = new Request(`http://app.example.com/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ experimentId }))}`);

            const response = await whileSignedIn(request, { auth: guard, places: createPlaces(), respond: (watched) => app.fetch(watched), every: 5 });

            expect(response.headers.get('content-type')).toContain('text/event-stream');

            let ended = false;

            const read = response.text().then(
                () => (ended = true),
                () => (ended = true),
            );

            await Bun.sleep(30);
            expect(ended).toBe(false);
            open = false;
            await read;
        }

        await rm(root, { recursive: true, force: true });
    });

    test('a request arrives whole, and what it started ends when its sender leaves', async () => {

        const guard = { readSession: () => ({ workspace: 'team' }) } as unknown as Auth;

        const left = Promise.withResolvers<void>();

        const respond = async (request: Request) => {

            if (request.method === 'POST') return Response.json({ size: (await request.text()).length, type: request.headers.get('content-type') });

            request.signal.addEventListener('abort', () => left.resolve(), { once: true });
            await left.promise;

            return new Response();
        };

        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => whileSignedIn(request, { auth: guard, places: createPlaces(), respond }) });

        try {

            const answer = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(900_000) });

            expect(await answer.json()).toEqual({ size: 900_000, type: 'application/json' });
            await expect(fetch(server.url, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
            await left.promise;
        } finally {

            await server.stop(true);
        }
    });

    test('closes the folder with the designs to other system users, as root', async () => {

        const root = join(webDist, 'experiments');

        await closeToOthers(root, 501);
        expect(existsSync(root)).toBe(false);

        for (let i = 0; i < 2; i++) {

            await closeToOthers(root, 0);
            expect((await stat(root)).mode & 0o777).toBe(0o700);
            await chmod(root, 0o755);
        }
    });

    test('refuses state changes from other sites', async () => {

        const handle = await handler();

        const response = await handle(
            new Request('http://app.example.com/auth/login', { method: 'POST', headers: { host: 'app.example.com', origin: 'https://evil.example' }, body: '{}' }),
        );

        expect(response.status).toBe(403);
    });

    test('without a sign-in answers only this computer, on every route', async () => {

        const open = await handler({ auth: undefined, localOnly: true, production: false });

        const refused: { host?: string; peer?: string; headers?: Record<string, string> }[] = [
            { host: 'evil.example' },
            { host: 'localhost.evil.example' },
            { host: '192.168.1.20:5175' },
            { peer: '192.168.1.20' },
            { peer: undefined },
            { headers: { 'x-forwarded-for': '192.168.1.20' } },
            { headers: { 'x-real-ip': '203.0.113.5' } },
            { headers: { forwarded: 'for=203.0.113.5' } },
        ];

        for (const path of ['/', '/health', '/auth/me', '/trpc/connection.get', '/export', '/anything']) {

            const ask = ({ host = 'localhost:5175', headers, ...rest }: (typeof refused)[number] = {}) =>
                open(new Request('http://' + host + path, { headers: { host, ...headers } }), 'peer' in rest ? rest.peer : '127.0.0.1');

            for (const request of refused) expect((await ask(request)).status).toBe(403);

            if (path !== '/export') expect((await ask()).status).toBe(200);

            // The Vite proxy reports where it was called from.
            if (path !== '/export') expect((await ask({ headers: { 'x-forwarded-for': '::1' } })).status).toBe(200);
        }

        const foreign = new Request('http://localhost:5175/trpc/connection.save', {
            method: 'POST',
            headers: { host: 'localhost:5175', origin: 'https://evil.example' },
            body: '{}',
        });

        expect((await open(foreign, '127.0.0.1')).status).toBe(403);
    });

    test('does not start without a sign-in where others could reach it', async () => {

        const start = (hostname: string, env: Record<string, string>) =>
            Bun.spawn(
                [
                    'bun',
                    '-e',
                    `import { startServer } from ${JSON.stringify(join(import.meta.dir, 'http.ts'))}; await startServer({ open: true, hostname: ${JSON.stringify(hostname)}, env: ${JSON.stringify(env)} });`,
                ],
                { cwd: webDist, env: { PATH: process.env.PATH }, stdout: 'pipe', stderr: 'pipe' },
            );

        for (const child of [start('0.0.0.0', {}), start('127.0.0.1', { NODE_ENV: 'production' })]) {

            expect(await child.exited).toBe(1);
            expect(await new Response(child.stderr).text()).toContain('your own computer only');
        }
    });

    test('reports an open server when sign-in is off, and unknown sign-in routes as missing', async () => {

        const open = await (await handler({ auth: undefined }))(new Request('http://app.example.com/auth/me'));

        expect(await open.json()).toEqual({ username: null, open: true });

        const handle = await handler();

        expect((await handle(new Request('http://app.example.com/auth/nothing'))).status).toBe(404);
        expect((await handle(new Request('http://app.example.com/auth/login'))).status).toBe(404);
    });
});
