import { chmod, mkdir } from 'node:fs/promises';
import { normalize, resolve, sep } from 'node:path';

import { $$experiment, $$harness, type DesignSandbox } from '@repo/harness';

import { createAccountEraser } from './account-erase.ts';
import { createAuth, type Auth, type SessionRevocations } from './auth.ts';
import { checkCadIsolation } from './cad-guard.ts';
import { createCleanUp, keepClean, ownsAccounts } from './clean-up.ts';
import { createConnections, type ConnectionsOptions } from './connections.ts';
import { exportResponse } from './export.ts';
import { createApp, createContext } from './index.ts';
import { createPasskeys, type Passkeys } from './passkeys.ts';
import { clientAddress, createGate, isLoopbackAddress, isLoopbackRequest, readBody } from './request.ts';

import type { Db } from 'mongodb';
import type { Workspace } from './access.ts';
import type { Places } from './places.ts';
import type { Snapshots } from './snapshots.ts';

// Everything the production server (main.ts) and the local development server (local.ts)
// have in common: the app, the routes, the headers and starting up. Neither the database
// driver nor any connection is opened here; each entry point brings its own database.

type Env = Readonly<Record<string, string | undefined>>;

/** Answers an extra sign-in route, or undefined when the request is not for it. Only the local development mode has one. */
export type ExtraSignIn = (request: Request, peer: string | undefined) => Response | undefined | Promise<Response | undefined>;

/** Deletes an account from Google or GitHub with everything in it. */
export type EraseAccount = (id: string) => Promise<void>;

export interface HttpOptions {
    app: { fetch(request: Request): Response | Promise<Response> };
    root: string;
    db?: Db;
    snapshots?: Snapshots;
    sandbox: DesignSandbox;
    /** Who has what going on. The app has to count with the same. */
    places: Places;
    /** Without it nobody signs in, and everything belongs to the team. */
    auth?: Auth;
    eraseAccount?: EraseAccount;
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

    // The system refuses to look for a file with a name that long.
    if (decoded.includes('\0') || decoded.length > 500) return new Response('Bad request', { status: 400 });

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

const isEventStream = (response: Response) => response.headers.get('content-type')?.startsWith('text/event-stream') === true;

// How long a live stream may go on after its session ended.
const SESSION_CHECK_MS = 15_000;

interface SignedInOptions {
    auth: Pick<Auth, 'readSession'>;
    places: Pick<Places, 'whenClosed'>;
    respond: (request: Request, workspace: Workspace) => Response | Promise<Response>;
    every?: number;
}

/**
 * Answers a request of somebody who is signed in, and breaks it off when their account is deleted. A live
 * stream outlasts the check at its start, so it is also cut off once its session ends. The answer tells what
 * is a stream, however its address was written.
 */
export async function whileSignedIn(request: Request, { auth, places, respond, every = SESSION_CHECK_MS }: SignedInOptions) {

    const session = auth.readSession(request);

    if (!session) return Response.json({ error: 'Not signed in' }, { status: 401 });

    const controller = new AbortController();

    const signal = AbortSignal.any([request.signal, controller.signal]);

    const forget = places.whenClosed(session.workspace, () => controller.abort());

    let response: Response;

    try {

        response = await respond(new Request(request, { signal }), session.workspace);
    } catch (error) {

        forget();
        throw error;
    }

    if (signal.aborted || !response.body || !isEventStream(response)) {

        forget();

        return response;
    }

    const check = setInterval(() => {

        if (!auth.readSession(request)) controller.abort();
    }, every).unref();

    // No signal tells that a stream ended by itself, so it goes through here.
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();

    void response.body
        .pipeTo(writable)
        .catch(() => undefined)
        .finally(() => {

            clearInterval(check);
            forget();
        });

    return new Response(readable, response);
}

/** The largest body is a conversation with the team, which is well below this. Requests that wait for their turn hold theirs in memory. */
const MAX_BODY_BYTES = 256 * 1024;

/** Bodies that may be on their way at the same time, of one account or address and of all together. */
const BODIES = { each: 20, all: 400 };

const tooMany = () => Response.json({ error: 'Too many requests at once. Try again in a moment.' }, { status: 429, headers: { connection: 'close' } });

const MEGABYTE = 1024 * 1024;

/**
 * Keeps track of the answers that accounts have not fetched yet. Each one stays in memory until then, and a model
 * takes many megabytes. So whoever asks again and again without reading gets no more after a while.
 */
export function createOutbox({ each, all } = { each: 64 * MEGABYTE, all: 192 * MEGABYTE }) {

    let unread: { workspace: Workspace; size: number; isOpen: () => boolean }[] = [];

    /** The answer to send. `isOpen` tells whether it is still on its way. */
    return async function send(answer: Response, workspace: Workspace, isOpen: () => boolean) {

        if (workspace === 'team' || !answer.body || isEventStream(answer)) return answer;

        const body = await answer.arrayBuffer();

        unread = unread.filter((other) => other.isOpen());

        const sizeOf = (answers: typeof unread) => answers.reduce((total, { size }) => total + size, 0);

        if (sizeOf(unread) >= all || sizeOf(unread.filter((other) => other.workspace === workspace)) >= each) return tooMany();

        unread.push({ workspace, size: body.byteLength, isOpen });

        return new Response(body, answer);
    };
}

/** Routes one request. `peer` is the address the connection came from, and `isOpen` tells whether the answer is still on its way. */
export async function createHttpHandler({
    app,
    root,
    db,
    snapshots,
    sandbox,
    places,
    auth,
    eraseAccount,
    passkeys,
    extraSignIn,
    webDist,
    localOnly = false,
    production,
}: HttpOptions) {

    const headers = production ? Object.entries(await securityHeaders(webDist)) : [];

    const visitors = createGate(BODIES);

    const members = createGate(BODIES);

    const send = createOutbox();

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
            case 'POST /auth/oauth/start':
                return auth.startOAuth(request);
            case 'GET /auth/callback/google':
                return auth.finishOAuth(request, 'google');
            case 'GET /auth/callback/github':
                return auth.finishOAuth(request, 'github');
            case 'POST /auth/account/delete':
                return auth.deleteAccount(request, eraseAccount);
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

    /** Answers with the app once the whole body is there, so that nothing is held up or counted for a request that never arrives. */
    async function callApp(request: Request, workspace: Workspace) {

        if (!request.body) return app.fetch(request);

        const leave = workspace === 'team' ? () => undefined : members(workspace);

        if (!leave) return tooMany();

        const sent = await readBody(request, { limit: MAX_BODY_BYTES }).finally(leave);

        return 'refused' in sent ? sent.refused : app.fetch(new Request(request, { body: sent.body }));
    }

    async function route(request: Request, peer: string | undefined, isOpen: () => boolean) {

        // Also stops a foreign site whose name was pointed at this computer.
        if (localOnly && !isLoopbackRequest(request, peer)) return Response.json({ error: 'Only this computer can use this server' }, { status: 403 });

        const { pathname } = new URL(request.url);

        if (pathname === '/health') return app.fetch(request);

        if (crossSite(request)) return Response.json({ error: 'Cross-site request refused' }, { status: 403 });

        if (pathname.startsWith('/auth/')) {

            const workspace = auth?.readSession(request)?.workspace;

            const leave = request.body && workspace !== 'team' ? visitors(workspace ?? clientAddress(request)) : () => undefined;

            if (!leave) return tooMany();

            try {

                return (await signInRoute(request, pathname, peer)) ?? Response.json({ error: 'Not found' }, { status: 404 });
            } finally {

                leave();
            }
        }

        if (pathname.startsWith('/trpc') || pathname === '/export') {

            const respond = async (allowed: Request, workspace: Workspace) => {

                const answer = pathname === '/export' ? exportResponse(allowed, { store: { root }, snapshots, sandbox, places, db, workspace }) : callApp(allowed, workspace);

                return send(await answer, workspace, isOpen);
            };

            return auth ? whileSignedIn(request, { auth, places, respond }) : respond(request, 'team');
        }

        return serveWeb(request, webDist);
    }

    return async function handle(request: Request, peer?: string, isOpen = () => false) {

        // HTTP/1.0 works without a host name, and then there is no whole address.
        if (!URL.canParse(request.url)) return new Response('Bad request', { status: 400 });

        // An unexpected failure still gets a plain answer with the security headers below.
        const response = await route(request, peer, isOpen).catch(() => new Response('Server error', { status: 500 }));

        for (const [name, value] of headers) response.headers.set(name, value);

        const { pathname } = new URL(request.url);

        // Private answers must not be kept by browsers or proxies.
        if (pathname.startsWith('/auth/') || pathname.startsWith('/trpc') || pathname === '/export') response.headers.set('cache-control', 'no-store');

        return response;
    };
}

/**
 * After this many seconds without progress, an answer that nobody reads is dropped. A connection that stays unused
 * after its answer ends as well. Railway keeps those for 60 seconds, so ending one before that could lose a request.
 */
const UNREAD_SECONDS = 75;

/** Listens, and tells `handle` about the connection of each request. */
export function listen({ handle, hostname, port }: { handle: Awaited<ReturnType<typeof createHttpHandler>>; hostname: string; port: number }) {

    return Bun.serve({
        hostname,
        port,
        async fetch(request, server) {

            const response = await handle(request, server.requestIP(request)?.address, () => server.requestIP(request) !== null);

            // It holds for this answer only. Work that is still going on and event streams may be silent for as long as they like.
            if (!isEventStream(response)) server.timeout(request, UNREAD_SECONDS);

            return response;
        },
        idleTimeout: 0,
        maxRequestBodySize: MAX_BODY_BYTES,
    });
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

export interface StartOptions {
    env: Env;
    db: Db;
    closeDb: () => Promise<void>;
    root: string;
    hostname: string;
    port: number;
    /** Which AI providers there are and where the choice of each user is kept. */
    connections: Omit<ConnectionsOptions, 'locked' | 'mayUseServer'>;
    /** Lets everybody in without a sign-in, which is safe only for the person at this computer. */
    open?: boolean;
    /** Shares experiment files through the database; without it they stay in `root`. */
    snapshots?: Snapshots;
    /** Makes the extra sign-in route once sign-in is set up. The production entry point never passes it. */
    extraSignIn?: (auth: Auth) => ExtraSignIn;
}

/** Closes the folder with everybody's designs to the other system users of a server that runs as root, which are the CAD compiler and the AI tools of its users. */
export async function closeToOthers(root: string, uid = process.getuid?.()) {

    if (uid !== 0) return;

    await mkdir(root, { recursive: true });
    await chmod(root, 0o700);
}

/** Prepares sign-in, designs and the CAD sandbox, then listens until it is told to stop. */
export async function startServer({ env, db, closeDb, root, hostname, port, connections: choices, open = false, snapshots, extraSignIn }: StartOptions) {

    if (open && (env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production' || !isLoopbackAddress(hostname)))
        exitWith('A server without sign-in must run on your own computer only.');

    await closeToOthers(root).catch(() => exitWith('Could not close the folder in EXPERIMENTS_ROOT to other system users.'));

    // One CAD sandbox for agent builds and STEP downloads.
    const sandbox = $$harness.createSandbox();

    // Where a design could read what the server knows, only people the operator chose may bring one.
    const takesMembers = (await checkCadIsolation(env, { sandbox })) !== false;

    let auth: Auth | undefined;

    try {

        auth = createAuth(env, { db, revocations: createRevocations(db), takesMembers });
    } catch (error) {

        exitWith('Invalid login configuration: ' + (error instanceof Error ? error.message : 'unknown error') + '.');
    }

    await auth?.restore().catch((error: unknown) => exitWith(`Could not load accounts and sign-outs (${error instanceof Error ? error.name : 'unknown error'}).`));

    for (const way of auth?.ways() ?? []) console.log(way);

    if (auth && !takesMembers) console.error('For that reason only admins can sign in.');

    const connections = createConnections({ ...choices, locked: !auth && !open, mayUseServer: auth?.mayUseServer });

    const context = { ...createContext(root, undefined, sandbox, connections, snapshots), db };

    const { store, places, sessions } = context;

    const eraser = auth && createAccountEraser({ accounts: auth.accounts, places, sessions, connections, store, snapshots, db });

    const mayErase = ownsAccounts(env);

    // Accounts that were being deleted when the last server stopped go first, or their drafts would be stored again.
    if (mayErase) await eraser?.resume();

    // Runs that the last server left unfinished keep the version the user saw last.
    const recovered = await (snapshots ? snapshots.recoverDrafts() : $$experiment.recoverDrafts({ root })).catch((error: unknown) => {

        console.error('Could not look for unfinished designs', error instanceof Error ? error.name : 'unknown error');

        return [];
    });

    if (recovered.length) console.log('Kept the drafts of ' + recovered.length + ' interrupted runs.');

    const app = createApp(context, auth?.identify);

    const handle = await createHttpHandler({
        app,
        root,
        db,
        snapshots,
        sandbox,
        places,
        auth,
        eraseAccount: eraser?.erase,
        passkeys: auth && createPasskeys({ auth, db, rpName: env.VITE_APP_NAME?.trim() || undefined }),
        extraSignIn: auth && extraSignIn?.(auth),
        // A single-service deployment also serves the built web app; locally Vite does this.
        webDist: env.WEB_DIST ? resolve(env.WEB_DIST) : undefined,
        localOnly: open,
        production: env.NODE_ENV === 'production',
    });

    function start() {

        try {

            return listen({ handle, hostname, port });
        } catch (error) {

            const code = error instanceof Error && 'code' in error ? error.code : undefined;

            if (code === 'EADDRINUSE') exitWith('Port ' + port + ' is already in use. Stop the program that uses it, or set PORT to another number.');
            throw error;
        }
    }

    const server = start();

    console.log('Engineering server listening on', server.url.href);

    keepClean(createCleanUp({ connections, mayErase, eraser, store, snapshots, db }));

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
