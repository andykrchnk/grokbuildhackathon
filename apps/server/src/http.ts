import { execFileSync } from 'node:child_process';
import { normalize, resolve, sep } from 'node:path';

import { $$experiment, $$harness, type DesignSandbox } from '@repo/harness';

import { createAuth, type Auth, type SessionRevocations } from './auth.ts';
import { createConnections, type ConnectionsOptions } from './connections.ts';
import { exportResponse } from './export.ts';
import { createApp, createContext } from './index.ts';
import { createPasskeys, type Passkeys } from './passkeys.ts';
import { isLoopbackAddress, isLoopbackRequest } from './request.ts';

import type { Db } from 'mongodb';
import type { Snapshots } from './snapshots.ts';

// Everything the production server (main.ts) and the local development server (local.ts)
// have in common: the app, the routes, the headers and starting up. Neither the database
// driver nor any connection is opened here; each entry point brings its own database.

type Env = Readonly<Record<string, string | undefined>>;

/** Answers an extra sign-in route, or undefined when the request is not for it. Only the local development mode has one. */
export type ExtraSignIn = (request: Request, peer: string | undefined) => Response | undefined | Promise<Response | undefined>;

export interface HttpOptions {
    app: { fetch(request: Request): Response | Promise<Response> };
    root: string;
    snapshots?: Snapshots;
    sandbox: DesignSandbox;
    auth?: Auth;
    passkeys?: Passkeys;
    extraSignIn?: ExtraSignIn;
    /** Folder of the built web app; locally Vite serves the pages. */
    webDist?: string;
    /** Answers only requests from this computer to this computer: the protection of a server without sign-in. */
    localOnly?: boolean;
    /** Adds the security headers, which only make sense for the built app over https. */
    production: boolean;
}

export function exitWith(message: string): never {

    console.error(message);
    process.exit(1);
}

async function serveWeb(request: Request, webDist: string | undefined) {

    if (!webDist) return new Response('Not found', { status: 404 });

    let decoded: string;

    try {

        decoded = decodeURIComponent(new URL(request.url).pathname);
    } catch {

        return new Response('Bad request', { status: 400 });
    }

    if (decoded.includes('\0')) return new Response('Bad request', { status: 400 });

    const path = normalize(decoded).replace(/^[/\\]+/, '');

    const target = resolve(webDist, path);

    const file = target.startsWith(webDist + sep) ? Bun.file(target) : undefined;

    if (file && (await file.exists())) return new Response(file);

    return new Response(Bun.file(resolve(webDist, 'index.html')), { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

// The built page carries two small inline scripts whose text changes with every build,
// so their hashes are read from index.html at startup instead of allowing inline scripts.
async function inlineScriptHashes(webDist: string | undefined) {

    if (!webDist) return '';

    const html = await Bun.file(resolve(webDist, 'index.html'))
        .text()
        .catch(() => '');

    return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map((match) => `'sha256-${new Bun.CryptoHasher('sha256').update(match[1] ?? '').digest('base64')}'`)
        .join(' ');
}

async function securityHeaders(webDist: string | undefined): Promise<Record<string, string>> {

    const policy = [
        "default-src 'self'",
        `script-src 'self' ${await inlineScriptHashes(webDist)}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self' data: blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "frame-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join('; ');

    return {
        'strict-transport-security': 'max-age=31536000; includeSubDomains',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'same-origin',
        'content-security-policy': policy,
        'cross-origin-opener-policy': 'same-origin',
        'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
    };
}

// Requests that change state must come from this site. SameSite=Strict already keeps the
// cookie off other sites' requests; this also refuses cross-site sign-in attempts.
function crossSite(request: Request) {

    if (request.method === 'GET' || request.method === 'HEAD') return false;

    const origin = request.headers.get('origin');

    if (!origin) return false;

    try {

        return new URL(origin).host !== request.headers.get('host');
    } catch {

        return true;
    }
}

// How long a live stream may go on after its session ended.
const SESSION_CHECK_MS = 15_000;

/** The same request, cut off once its session ends: a live stream outlasts the check at its start. */
export function whileSignedIn(request: Request, auth: Auth, every = SESSION_CHECK_MS) {

    const controller = new AbortController();

    const check = setInterval(() => {

        if (!auth.readSession(request)) controller.abort();
    }, every).unref();

    const signal = AbortSignal.any([request.signal, controller.signal]);

    signal.addEventListener('abort', () => clearInterval(check), { once: true });

    return new Request(request, { signal });
}

/** Routes one request. `peer` is the address the connection came from. */
export async function createHttpHandler({ app, root, snapshots, sandbox, auth, passkeys, extraSignIn, webDist, localOnly = false, production }: HttpOptions) {

    const headers = production ? Object.entries(await securityHeaders(webDist)) : [];

    async function signInRoute(request: Request, pathname: string, peer: string | undefined) {

        if (!auth) return Response.json({ username: null, open: true });

        const extra = await extraSignIn?.(request, peer);

        if (extra) return extra;

        switch (request.method + ' ' + pathname) {
            case 'POST /auth/login':
                return auth.login(request);
            case 'POST /auth/logout':
                return auth.logout(request);
            case 'GET /auth/me':
                return auth.me(request);
            case 'POST /auth/passkey/options':
                return passkeys?.signInOptions(request);
            case 'POST /auth/passkey/login':
                return passkeys?.signIn(request);
            case 'GET /auth/passkeys':
                return passkeys?.list(request);
            case 'POST /auth/passkeys/options':
                return passkeys?.addOptions(request);
            case 'POST /auth/passkeys':
                return passkeys?.add(request);
            case 'POST /auth/passkeys/rename':
                return passkeys?.rename(request);
            case 'POST /auth/passkeys/remove':
                return passkeys?.remove(request);
        }
    }

    async function route(request: Request, peer: string | undefined) {

        // Also stops a foreign site whose name was pointed at this computer.
        if (localOnly && !isLoopbackRequest(request, peer)) return Response.json({ error: 'Only this computer can use this server' }, { status: 403 });

        const { pathname } = new URL(request.url);

        if (pathname === '/health') return app.fetch(request);

        if (crossSite(request)) return Response.json({ error: 'Cross-site request refused' }, { status: 403 });

        if (pathname.startsWith('/auth/')) return (await signInRoute(request, pathname, peer)) ?? Response.json({ error: 'Not found' }, { status: 404 });

        if (pathname.startsWith('/trpc')) {

            if (auth && !auth.readSession(request)) return Response.json({ error: 'Not signed in' }, { status: 401 });

            return app.fetch(auth && pathname === '/trpc/agent.events' ? whileSignedIn(request, auth) : request);
        }

        if (pathname === '/export') {

            if (auth && !auth.readSession(request)) return Response.json({ error: 'Not signed in' }, { status: 401 });

            return exportResponse(request, { store: { root }, snapshots, sandbox });
        }

        return serveWeb(request, webDist);
    }

    return async function handle(request: Request, peer?: string) {

        // An unexpected failure still gets a plain answer with the security headers below.
        const response = await route(request, peer).catch(() => new Response('Server error', { status: 500 }));

        for (const [name, value] of headers) response.headers.set(name, value);

        const { pathname } = new URL(request.url);

        // Private answers must not be kept by browsers or proxies.
        if (pathname.startsWith('/auth/') || pathname.startsWith('/trpc') || pathname === '/export') response.headers.set('cache-control', 'no-store');

        return response;
    };
}

// Sign-outs survive restarts; MongoDB drops each entry once the session would have expired anyway.
function createRevocations(db: Db): SessionRevocations {

    const revocationCollection = db.collection<{ _id: string; expiresAt: Date }>('auth_revocations');

    return {
        async load() {

            await revocationCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

            return (await revocationCollection.find({ expiresAt: { $gt: new Date() } }).toArray()).map((entry) => entry._id);
        },
        async save(id, expiresAt) {

            await revocationCollection.updateOne({ _id: id }, { $set: { expiresAt } }, { upsert: true });
        },
    };
}

// Proves at startup that the CAD compiler's user cannot read the server's environment.
function checkCadUser(env: Env) {

    const uid = env.CAD_UID;

    if (env.CAD_RUNTIME !== 'process' || !uid || process.getuid?.() !== 0) return;

    try {

        const probe = "let r='readable';try{require('fs').readFileSync('/proc/1/environ')}catch{r='protected'}console.log(process.getuid()+' '+r)";

        const [user, environment] = execFileSync('setpriv', ['--reuid=' + uid, '--regid=' + (env.CAD_GID ?? uid), '--clear-groups', '--no-new-privs', 'node', '-e', probe], {
            encoding: 'utf8',
            timeout: 10000,
            env: { PATH: env.PATH },
        })
            .trim()
            .split(' ');

        console.log(`CAD compiler runs as uid ${user}; server environment ${environment}.`);
    } catch {

        console.error('CAD compiler user switch failed; designs will not build.');
    }
}

export interface StartOptions {
    env: Env;
    db: Db;
    closeDb: () => Promise<void>;
    root: string;
    hostname: string;
    port: number;
    /** Which AI providers there are and where the choice of each user is kept. */
    connections: Omit<ConnectionsOptions, 'locked'>;
    /** Lets everybody in without a sign-in, which is safe only for the person at this computer. */
    open?: boolean;
    /** Shares experiment files through the database; without it they stay in `root`. */
    snapshots?: Snapshots;
    /** Makes the extra sign-in route once sign-in is set up. The production entry point never passes it. */
    extraSignIn?: (auth: Auth) => ExtraSignIn;
}

/** Prepares sign-in, designs and the CAD sandbox, then listens until it is told to stop. */
export async function startServer({ env, db, closeDb, root, hostname, port, connections: choices, open = false, snapshots, extraSignIn }: StartOptions) {

    if (open && (env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production' || !isLoopbackAddress(hostname)))
        exitWith('A server without sign-in must run on your own computer only.');

    // Runs that the last server left unfinished keep the version the user saw last.
    const recovered = await (snapshots ? snapshots.recoverDrafts() : $$experiment.recoverDrafts({ root })).catch((error: unknown) => {

        console.error('Could not look for unfinished designs', error instanceof Error ? error.name : 'unknown error');

        return [];
    });

    if (recovered.length) console.log('Kept the drafts of ' + recovered.length + ' interrupted runs.');

    // One CAD sandbox for agent builds and STEP downloads.
    const sandbox = $$harness.createSandbox();

    let auth: Auth | undefined;

    try {

        auth = createAuth(env, createRevocations(db));
    } catch (error) {

        exitWith('Invalid login configuration: ' + (error instanceof Error ? error.message : 'unknown error') + '.');
    }

    await auth?.restore().catch((error: unknown) => exitWith(`Could not load sign-outs (${error instanceof Error ? error.name : 'unknown error'}).`));

    const connections = createConnections({ ...choices, locked: !auth && !open });

    const app = createApp({ ...createContext(root, undefined, sandbox, connections, snapshots), db }, (request) => auth?.readSession(request)?.username);

    const handle = await createHttpHandler({
        app,
        root,
        snapshots,
        sandbox,
        auth,
        passkeys: auth && createPasskeys({ auth, db, rpName: env.VITE_APP_NAME?.trim() || undefined }),
        extraSignIn: auth && extraSignIn?.(auth),
        // A single-service deployment also serves the built web app; locally Vite does this.
        webDist: env.WEB_DIST ? resolve(env.WEB_DIST) : undefined,
        localOnly: open,
        production: env.NODE_ENV === 'production',
    });

    checkCadUser(env);

    function listen() {

        try {

            // The largest legitimate body is a chat message; Bun's default allows 128 MiB.
            return Bun.serve({
                hostname,
                port,
                fetch: (request, connection) => handle(request, connection.requestIP(request)?.address),
                idleTimeout: 0,
                maxRequestBodySize: 1024 * 1024,
            });
        } catch (error) {

            const code = error instanceof Error && 'code' in error ? error.code : undefined;

            if (code === 'EADDRINUSE') exitWith('Port ' + port + ' is already in use. Stop the program that uses it, or set PORT to another number.');
            throw error;
        }
    }

    const server = listen();

    console.log('Engineering server listening on', server.url.href);

    // SIGHUP comes when somebody closes the terminal the server runs in.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {

        process.once(signal, async () => {

            connections.close();
            // Live streams never end by themselves and would keep the server from stopping.
            await server.stop(true);
            await closeDb();
            process.exit(0);
        });
    }

    return server;
}
