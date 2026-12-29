import { existsSync } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, spyOn, test } from 'bun:test';

import { createAuth, type Auth } from './auth.ts';
import { $$designs } from './designs.ts';
import { closeToOthers, createHttpHandler, createOutbox, listen, whileSignedIn, type HttpOptions } from './http.ts';
import { createApp, createContext } from './index.ts';
import { createMemoryDb } from './memory-db.ts';
import { createPlaces } from './places.ts';
import { createGate, readBody } from './request.ts';

import type { Workspace } from './access.ts';

const webDist = await mkdtemp(join(tmpdir(), 'web-dist-'));

await writeFile(join(webDist, 'index.html'), '<title>App</title><script>start()</script>');

afterAll(() => rm(webDist, { recursive: true, force: true }));

/** For another program. With this home it keeps nothing outside of the folder that goes away. */
const OWN_PROGRAM = { PATH: process.env.PATH, HOME: webDist };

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
        expect(response.headers.get('cache-control')).toBe('no-cache');

        // Voice input needs the microphone, on this site only.
        expect(response.headers.get('permissions-policy')).toContain('microphone=(self)');

        const policy = response.headers.get('content-security-policy')!;

        expect(policy).toContain(`script-src 'self' 'sha256-${new Bun.CryptoHasher('sha256').update('start()').digest('base64')}'`);
        expect(policy).toContain("frame-ancestors 'none'");
    });

    test('serves the files for crawlers as themselves and not as the page of the app', async () => {

        const folder = join(import.meta.dir, '../../web/public');

        const handle = await handler({ webDist: folder });

        for (const [name, type] of [
            ['robots.txt', /^text\/plain; ?charset=utf-8$/i],
            ['llms.txt', /^text\/plain; ?charset=utf-8$/i],
            ['llms-full.txt', /^text\/plain; ?charset=utf-8$/i],
            ['sitemap.xml', /^(text|application)\/xml\b/i],
            ['google3aceae8ae9bab5c8.html', /^text\/html\b/i],
        ] as const) {

            const response = await handle(new Request('http://app.example.com/' + name));

            expect(response.status).toBe(200);
            expect(response.headers.get('content-type')).toMatch(type);
            expect(await response.text()).toBe(await Bun.file(join(folder, name)).text());
        }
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

            const answer = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(200_000) });

            expect(await answer.json()).toEqual({ size: 200_000, type: 'application/json' });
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
                { cwd: webDist, env: OWN_PROGRAM, stdout: 'pipe', stderr: 'pipe' },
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

    test('answers an address that is not whole or far too long', async () => {

        const handle = await handler();

        // HTTP/1.0 works without a Host header, and Bun then gives only the path.
        expect((await handle({ url: '/designs/1', method: 'GET', headers: new Headers() } as Request)).status).toBe(400);
        expect((await handle(new Request('http://app.example.com/' + 'a'.repeat(7000)))).status).toBe(400);
    });
});

const ANA: Workspace = 'acct:11111111-1111-4111-8111-111111111111';

const BEN: Workspace = 'acct:22222222-2222-4222-8222-222222222222';

/** Sends exactly these bytes, because fetch always tells how long a body is. */
function talk(port: number, ...pieces: string[]) {

    const socket = connect(port, '127.0.0.1');

    const answered = Promise.withResolvers<string>();

    const closed = Promise.withResolvers<void>();

    let answer = '';

    socket.setNoDelay(true);
    socket.on('error', () => undefined);
    socket.on('close', () => closed.resolve());
    socket.on('data', (data) => {

        answer += data;

        if (answer.includes('\r\n\r\n')) answered.resolve(answer);
    });

    async function send(...more: string[]) {

        for (const piece of more) {

            await new Promise((sent) => socket.write(piece, sent));
            // Otherwise the pieces could travel together.
            await Bun.sleep(5);
        }
    }

    const sent = send(...pieces);

    return {
        answer: answered.promise,
        status: answered.promise.then((text) => Number(text.split(' ')[1])),
        closed: closed.promise,
        sent,
        send,
        /** Everything that has arrived so far. */
        heard: () => answer,
        leave: () => socket.destroy(),
    };
}

/** A server that listens, where the cookie names the account. Without one nobody is signed in. */
async function online(options: Partial<HttpOptions> = {}) {

    const readSession = (request: Request) => {

        const workspace = request.headers.get('cookie');

        return workspace ? { username: workspace, workspace } : undefined;
    };

    const handle = await handler({ auth: { ...auth, readSession } as unknown as Auth, production: false, ...options });

    const server = listen({ handle, hostname: '127.0.0.1', port: 0 });

    return { send: (...pieces: string[]) => talk(server.port!, ...pieces), stop: () => server.stop(true) };
}

/** The start of a POST. `length` is announced, or else the body comes in chunks of any size. */
function post(path: string, { cookie = '', length, address }: { cookie?: string; length?: number; address?: string } = {}) {

    const lines = [
        `POST ${path} HTTP/1.1`,
        'Host: localhost',
        'Content-Type: application/json',
        ...(cookie ? ['Cookie: ' + cookie] : []),
        ...(address ? ['X-Real-IP: ' + address] : []),
        length === undefined ? 'Transfer-Encoding: chunked' : 'Content-Length: ' + length,
    ];

    return lines.join('\r\n') + '\r\n\r\n';
}

/** Begins a chunk of a megabyte, of which as much follows as somebody likes to send. */
const CHUNK = '100000\r\n';

describe('bodies', () => {

    test('one that comes in pieces is refused as soon as it is too large, also before it ends', async () => {

        const site = await online();

        try {

            for (const [path, cookie, size] of [
                ['/auth/login', '', 5000],
                ['/trpc/design.rename', ANA, 300_000],
                ['/trpc/design.rename', 'team', 300_000],
            ] as const) {

                const request = site.send(post(path, { cookie }) + CHUNK, 'x'.repeat(size));

                const answer = await request.answer;

                expect(answer).toStartWith('HTTP/1.1 413');
                expect(answer.toLowerCase()).toContain('\r\nconnection: close\r\n');
                request.leave();
            }
        } finally {

            await site.stop();
        }
    });

    test('one that comes in pieces arrives whole', async () => {

        const site = await online({ app: { fetch: async (request) => new Response(request.headers.get('content-type') + ' ' + (await request.text())) } });

        try {

            expect(await site.send(post('/trpc/design.rename', { cookie: ANA }), '3\r\nabc\r\n', '2\r\nde\r\n', '0\r\n\r\n').answer).toEndWith('application/json abcde');
            expect(await site.send(post('/trpc/design.rename', { cookie: ANA, length: 5 }), 'ab', 'cde').answer).toEndWith('application/json abcde');
        } finally {

            await site.stop();
        }
    });

    test('what a whole one started ends when its sender leaves', async () => {

        const started = Promise.withResolvers<void>();

        const ended = Promise.withResolvers<void>();

        const app = {
            async fetch(request: Request) {

                request.signal.addEventListener('abort', () => ended.resolve(), { once: true });
                started.resolve();
                await ended.promise;

                return new Response();
            },
        };

        const site = await online({ app });

        try {

            const request = site.send(post('/trpc/stress.run', { cookie: ANA, length: 2 }) + '{}');

            await started.promise;
            request.leave();
            await ended.promise;
        } finally {

            await site.stop();
        }
    });

    test('nobody waits for one that the answer does not need', async () => {

        const site = await online();

        try {

            for (const [path, status] of [
                ['/health', 200],
                ['/', 200],
                ['/export', 401],
                ['/trpc/design.rename', 401],
                ['/auth/logout', 200],
                ['/auth/nothing', 404],
            ] as const) {

                const request = site.send(post(path, { length: 500 }) + 'half');

                expect([path, await request.status]).toEqual([path, status]);
                request.leave();
            }
        } finally {

            await site.stop();
        }
    });

    test('one that broke off or never ends does not hold up the deletion of the account', async () => {

        const root = await mkdtemp(join(tmpdir(), 'http-'));

        const places = createPlaces({ closingMs: 300 });

        const context = { ...createContext(root), db: createMemoryDb().db, places };

        const arrived = spyOn(places, 'whenClosed');

        const site = await online({ places, app: createApp(context, (request) => ({ user: 'ana', workspace: request.headers.get('cookie') as Workspace })) });

        const begin = async (workspace: Workspace) => {

            const before = arrived.mock.calls.length;

            const request = site.send(post('/trpc/design.rename', { cookie: workspace, length: 500 }) + '{"designId":');

            while (arrived.mock.calls.length === before) await Bun.sleep(1);

            return request;
        };

        try {

            const lost = await begin(ANA);

            lost.leave();
            await lost.closed;
            await places.close(ANA);

            const silent = await begin(BEN);

            await places.close(BEN);
            expect(await silent.status).toBe(408);
            silent.leave();
        } finally {

            await site.stop();
            await rm(root, { recursive: true, force: true });
        }
    });

    test('one that never ends is given up after a while', async () => {

        const request = new Request('http://app.example.com/', { method: 'POST', body: new ReadableStream() });

        const sent = await readBody(request, { limit: 10, patienceMs: 1 });

        expect('refused' in sent && [sent.refused.status, sent.refused.headers.get('connection')]).toEqual([408, 'close']);
    });

    test('only some may be on their way at the same time', async () => {

        const enter = createGate({ each: 2, all: 3 });

        const leave = enter('ana')!;

        expect(enter('ana')).toBeFunction();
        expect(enter('ana')).toBeUndefined();

        const leaveToo = enter('ben')!;

        expect(enter('eva')).toBeUndefined();
        leave();
        leaveToo();
        expect(enter('ana')).toBeFunction();
        expect(enter('eva')).toBeFunction();
        expect(enter('eva')).toBeUndefined();
    });

    test('whoever keeps sending halves is refused, but nobody else', async () => {

        const site = await online();

        const halves = (request: () => string) => Promise.all(Array.from({ length: 25 }, () => site.send(request() + 'half')));

        try {

            for (const [path, mine, other] of [
                ['/auth/login', { address: '203.0.113.5' }, { address: '203.0.113.6' }],
                ['/auth/login', { cookie: ANA }, { cookie: 'team' }],
                ['/trpc/design.rename', { cookie: ANA }, { cookie: BEN }],
            ] as const) {

                const open = await halves(() => post(path, { ...mine, length: 500 }));

                // Twenty of them still wait, so only the others were answered.
                const refused = new Set<unknown>();

                for (const request of open) void request.status.then(() => refused.add(request));

                while (refused.size < 5) await Bun.sleep(1);

                for (const request of refused) expect(await (request as (typeof open)[number]).status).toBe(429);

                expect(await site.send(post(path, { ...mine, length: 2 }) + '{}').status).toBe(429);
                expect(await site.send(post(path, { ...other, length: 2 }) + '{}').status).not.toBe(429);

                for (const { leave } of open) leave();

                while ((await site.send(post(path, { ...mine, length: 2 }) + '{}').status) === 429) await Bun.sleep(1);
            }
        } finally {

            await site.stop();
        }
    });
});

describe('answers', () => {

    test('whoever does not fetch theirs gets no more after a while', async () => {

        const send = createOutbox({ each: 100, all: 150 });

        const unread = new Set<string>();

        const ask = async (workspace: Workspace, name: string, answer = new Response('x'.repeat(60))) => {

            unread.add(name);

            return (await send(answer, workspace, () => unread.has(name))).status;
        };

        expect([await ask(ANA, 'a'), await ask(ANA, 'b'), await ask(ANA, 'c')]).toEqual([200, 200, 429]);
        expect([await ask(BEN, 'd'), await ask(BEN, 'e')]).toEqual([200, 429]);
        expect([await ask('team', 'f'), await ask(BEN, 'g', new Response('data: 1', { headers: { 'content-type': 'text/event-stream' } }))]).toEqual([200, 200]);

        unread.delete('a');
        expect(await ask(ANA, 'h')).toBe(200);
    });

    test('the limit holds for the answers of the app', async () => {

        const large = Buffer.alloc(40 * 1024 * 1024);

        const readSession = () => ({ username: ANA, workspace: ANA });

        const handle = await handler({ auth: { ...auth, readSession } as unknown as Auth, app: { fetch: () => new Response(large) } });

        const ask = async () => (await handle(new Request('http://app.example.com/trpc/experiment.preview'), undefined, () => true)).status;

        expect([await ask(), await ask(), await ask()]).toEqual([200, 200, 429]);
    });

    test('an answer counts as unread until its last byte is on its way', async () => {

        let isOpen = () => false;

        const server = listen({
            handle: async (_request, _peer, answers) => {

                isOpen = answers!;

                return new Response('x'.repeat(20_000_000));
            },
            hostname: '127.0.0.1',
            port: 0,
        });

        let size = 0;

        const done = Promise.withResolvers<void>();

        const began = Promise.withResolvers<void>();

        try {

            const socket = await Bun.connect({
                hostname: '127.0.0.1',
                port: server.port!,
                socket: {
                    data(own, data) {

                        if (!size) own.pause();
                        size += data.byteLength;
                        began.resolve();

                        if (size > 20_000_000) done.resolve();
                    },
                },
            });

            socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
            await began.promise;
            await Bun.sleep(20);
            expect(isOpen()).toBe(true);
            socket.resume();
            await done.promise;

            while (isOpen()) await Bun.sleep(1);

            socket.end();
        } finally {

            await server.stop(true);
        }
    });

    test('one that nobody reads is dropped, but never a stream or work that goes on', async () => {

        const steps: string[] = [];

        const working = Promise.withResolvers<void>();

        const serve = spyOn(Bun, 'serve').mockImplementation(((options: unknown) => options) as unknown as typeof Bun.serve);

        const { fetch } = listen({
            handle: async (request) => {

                await working.promise;
                steps.push('answered');

                return new Response('', { headers: { 'content-type': request.url.endsWith('/stream') ? 'text/event-stream' : 'application/json' } });
            },
            hostname: '127.0.0.1',
            port: 0,
        }) as unknown as { fetch(request: Request, server: object): Promise<Response> };

        serve.mockRestore();

        const own = { requestIP: () => null, timeout: (_: Request, seconds: number) => steps.push('timeout ' + seconds) };

        const asked = fetch(new Request('http://localhost/'), own);

        await Bun.sleep(1);
        expect(steps).toEqual([]);
        working.resolve();
        await asked;
        await fetch(new Request('http://localhost/stream'), own);
        expect(steps).toEqual(['answered', 'timeout 75', 'answered']);
    });
});

// What protects the server here is Bun itself, so the image runs these with the version and the system it brings.
describe('Bun', () => {

    /** Before this version, one body that is cut in the middle of a line end keeps the server busy for ever, whatever the server does. */
    const freezes = Bun.semver.order(Bun.version, '1.3.11') < 0;

    test.skipIf(freezes)('goes on answering however a body is cut into pieces', async () => {

        const program = `import { listen } from ${JSON.stringify(join(import.meta.dir, 'http.ts'))};
            const { port } = listen({ handle: async (request) => new Response(await request.text()), hostname: '127.0.0.1', port: 0 });
            console.log(port);`;

        // A program of its own, because a server that hangs could not even end its test.
        const child = Bun.spawn(['bun', '-e', program], { cwd: webDist, env: OWN_PROGRAM, stdout: 'pipe' });

        const body = '3\r\nabc\r\n0\r\n\r\n';

        try {

            const { value } = await child.stdout.getReader().read();

            const port = Number(new TextDecoder().decode(value));

            for (let cut = 1; cut < body.length; cut++) {

                const upload = talk(port, post('/'), body.slice(0, cut), body.slice(cut));

                await upload.sent;

                const other = talk(port, 'GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');

                expect([body.slice(0, cut), await Promise.race([other.status, Bun.sleep(10_000)])]).toEqual([body.slice(0, cut), 200]);
                upload.leave();
                other.leave();
            }
        } finally {

            child.kill('SIGKILL');
        }
    });

    // It takes some seconds, and only the system that the server runs on counts.
    test.skipIf(process.platform !== 'linux')('drops an answer that nobody reads, but nothing that comes after an answer on the same connection', async () => {

        type Listener = { fetch(request: Request, own: Pick<Bun.Server<undefined>, 'requestIP' | 'timeout'>): Promise<Response> };

        const serve = Bun.serve;

        // The real limit would take more than a minute.
        const hurry = ({ fetch, ...options }: Listener) =>
            serve({ ...options, fetch: (request, own) => fetch(request, { requestIP: () => own.requestIP(request), timeout: () => own.timeout(request, 1) }) });

        const hurried = spyOn(Bun, 'serve').mockImplementation(hurry as unknown as typeof Bun.serve);

        // Bun looks every four seconds whether somebody is over the limit.
        const silence = 6000;

        let isUnread = () => true;

        const server = listen({
            handle: async (request, _peer, isOpen) => {

                const { pathname } = new URL(request.url);

                if (pathname === '/large') {

                    isUnread = isOpen!;

                    return new Response('x'.repeat(20_000_000));
                }

                if (pathname === '/slow') await Bun.sleep(silence);

                if (pathname !== '/stream') return new Response(pathname);

                const events = new ReadableStream({
                    async start(controller) {

                        await Bun.sleep(silence);
                        controller.enqueue('data: /stream');
                        controller.close();
                    },
                });

                return new Response(events, { headers: { 'content-type': 'text/event-stream' } });
            },
            hostname: '127.0.0.1',
            port: 0,
        });

        hurried.mockRestore();

        const get = (path: string) => `GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`;

        try {

            const lazy = await Bun.connect({ hostname: '127.0.0.1', port: server.port!, socket: { data: (own) => own.pause() } });

            lazy.write(get('/large'));

            const used = ['/slow', '/stream'].map(async (path) => {

                const connection = talk(server.port!, get('/first'));

                await connection.answer;
                await connection.send(get(path));

                while (!connection.heard().includes(path)) {

                    expect(await Promise.race([connection.closed.then(() => path + ' was cut off'), Bun.sleep(50)])).toBeUndefined();
                }
            });

            await Promise.all(used);

            while (isUnread()) await Bun.sleep(50);

            lazy.end();
        } finally {

            await server.stop(true);
        }
    });
});
