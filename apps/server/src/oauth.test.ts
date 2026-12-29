import { createHash } from 'node:crypto';

import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';

import type { SignInProvider } from '@repo/types';

import { ACCOUNTS_COLLECTION } from './accounts.ts';
import { createAuth, type AuthOptions } from './auth.ts';
import { createHttpHandler, type HttpOptions } from './http.ts';
import { createApp, createContext } from './index.ts';
import { createMemoryDb } from './memory-db.ts';
import { pageAddress, readOAuthSettings } from './oauth.ts';
import { createPasskeys } from './passkeys.ts';
import { createSigner } from './signed-cookies.ts';

const HOST = 'app.example.com';

const PASSWORD = 'correct horse battery';

const env = {
    NODE_ENV: 'production',
    ALLOWED_USERS: 'ana:' + Bun.password.hashSync(PASSWORD),
    SESSION_SECRET: 's'.repeat(40),
    PUBLIC_URL: 'https://' + HOST,
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    GITHUB_CLIENT_ID: 'github-id',
    GITHUB_CLIENT_SECRET: 'github-secret',
    ADMIN_GITHUB_IDS: '1001, 1002',
};

const GOOGLE = 'https://accounts.google.com';

const cleo = { sub: 'google-cleo', name: 'Cleo', email: 'cleo@private.example', picture: 'https://private.example/cleo.png' };

const dan = { sub: 'google-dan', name: 'Dan' };

const gil = { id: 5005, login: 'gil', name: null, email: 'gil@private.example' };

const admin = { id: 1001, login: 'owner', name: 'Owner' };

/** Stands in for Google and GitHub, as strict as they are about the secret, the callback address and PKCE. */
function createServices() {

    const codes = new Map<string, { challenge: string; redirect: string; person: object }>();

    const tokens = new Map<string, object>();

    const calls: string[] = [];

    /** Replaces the next answer from an address that contains the text. */
    let broken: { at: string; answer: () => Response } | undefined;

    const CLIENTS: Record<string, string> = { 'google-id': 'google-secret', 'github-id': 'github-secret' };

    return {
        calls,
        breakAt(at: string, answer: () => Response) {

            broken = { at, answer };
        },
        /** The person agrees on the page of the service, which sends the browser back to this address. */
        agree(address: string, person: object, add: Record<string, string | undefined> = {}) {

            const asked = new URL(address).searchParams;

            const code = crypto.randomUUID();

            const redirect = asked.get('redirect_uri')!;

            codes.set(code, { challenge: asked.get('code_challenge')!, redirect, person });

            const back = new URL(redirect);

            const answer = { code, state: asked.get('state')!, ...(address.startsWith(GOOGLE) ? { iss: GOOGLE } : {}), ...add };

            for (const [name, value] of Object.entries(answer)) if (value !== undefined) back.searchParams.set(name, value);

            return back;
        },
        async fetch(url: string, init: RequestInit) {

            const headers = new Headers(init.headers);

            calls.push(url);

            if (!headers.get('user-agent') || !headers.get('accept')?.includes('json')) return new Response('Bad request', { status: 403 });

            if (broken && url.includes(broken.at)) {

                const { answer } = broken;

                broken = undefined;

                return answer();
            }

            if (init.method === 'POST') {

                const sent = init.body as URLSearchParams;

                const granted = codes.get(sent.get('code')!);

                codes.delete(sent.get('code')!);

                const fits =
                    granted &&
                    CLIENTS[sent.get('client_id')!] === sent.get('client_secret') &&
                    granted.redirect === sent.get('redirect_uri') &&
                    granted.challenge === createHash('sha256').update(sent.get('code_verifier')!).digest('base64url');

                // GitHub answers a refusal with status 200.
                if (!fits) return Response.json({ error: 'bad_verification_code', error_description: 'private words' });

                const token = 'token-' + crypto.randomUUID();

                tokens.set(token, granted.person);

                return Response.json({ access_token: token, token_type: 'bearer' });
            }

            const person = tokens.get(headers.get('authorization')?.replace('Bearer ', '') ?? '');

            return person ? Response.json(person) : Response.json({ message: 'Bad credentials' }, { status: 401 });
        },
    };
}

interface SiteOptions extends Omit<AuthOptions, 'db' | 'fetch'> {
    settings?: Record<string, string>;
    memory?: ReturnType<typeof createMemoryDb>;
    eraseAccount?: HttpOptions['eraseAccount'];
}

/** A server over one in-memory database, and browsers that treat cookies as real ones do. */
async function createSite({ settings = {}, memory = createMemoryDb(), eraseAccount, ...options }: SiteOptions = {}) {

    const services = createServices();

    const auth = createAuth({ ...env, ...settings }, { ...options, db: memory.db, fetch: services.fetch })!;

    await auth.restore();

    const context = { ...createContext('/nowhere'), db: memory.db };

    const handle = await createHttpHandler({
        app: createApp(context, auth.identify),
        root: '/nowhere',
        db: memory.db,
        places: context.places,
        sandbox: {} as HttpOptions['sandbox'],
        auth,
        eraseAccount,
        passkeys: createPasskeys({ auth, db: memory.db }),
        production: true,
    });

    function browser({ address = '1.1.1.1', cookies = new Map<string, string>() } = {}) {

        async function send(path: string, { body, host = HOST, fromOutside = false }: { body?: unknown; host?: string; fromOutside?: boolean } = {}) {

            const { pathname } = new URL(path, 'http://' + host);

            const sent = [...cookies].filter(([name]) => (name === 'tendon_session' ? !fromOutside : pathname.startsWith('/auth/callback')));

            const response = await handle(
                new Request('http://' + host + path, {
                    method: body === undefined ? 'GET' : 'POST',
                    headers: {
                        host,
                        cookie: sent.map(([name, value]) => name + '=' + value).join('; '),
                        'x-real-ip': address,
                        ...(body === undefined ? {} : { 'content-type': 'application/json', origin: 'https://' + host }),
                    },
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                }),
                '10.0.0.1',
            );

            for (const set of response.headers.getSetCookie()) {

                const [name, value] = set.split(';')[0]!.split('=') as [string, string];

                if (set.includes('Max-Age=0')) cookies.delete(name);
                else cookies.set(name, value);
            }

            return response;
        }

        const start = async (provider: SignInProvider, input: object = {}) => {

            const response = await send('/auth/oauth/start', { body: { provider, ...input } });

            expect(response.status).toBe(200);

            return ((await response.json()) as { url: string }).url;
        };

        /** The service sends the browser back, so the strict cookie stays behind. */
        const comeBack = async (to: URL) => (await send(to.pathname + to.search, { fromOutside: true })).headers.get('location');

        return {
            cookies,
            send,
            start,
            comeBack,
            /** The whole way there and back. Answers with the page it ends on. */
            signIn: async (provider: SignInProvider, person: object, input: object = {}) => comeBack(services.agree(await start(provider, input), person)),
            me: async () => (await send('/auth/me')).json() as Promise<any>,
            post: (path: string, body: unknown = {}) => send(path, { body }),
        };
    }

    return { auth, memory, services, browser, accounts: () => memory.collections.get(ACCOUNTS_COLLECTION)!.docs };
}

afterEach(() => void setSystemTime());

describe('signing in with a service', () => {

    test('makes a private account on the first visit and finds it again', async () => {

        const { auth, browser, services, accounts } = await createSite();

        const page = browser();

        const url = new URL(await page.start('google', { back: '/?design=one' }));

        expect(url.origin + url.pathname).toBe(GOOGLE + '/o/oauth2/v2/auth');
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            client_id: 'google-id',
            redirect_uri: 'https://app.example.com/auth/callback/google',
            response_type: 'code',
            scope: 'openid profile',
            code_challenge_method: 'S256',
            prompt: 'select_account',
        });

        expect(await page.comeBack(services.agree(url.href, cleo))).toBe('/?design=one');

        const me = await page.me();

        expect(me).toEqual({ username: expect.stringMatching(/^acct:[0-9a-f-]{36}$/), name: 'Cleo', role: 'member', provider: 'google' });

        // Only who it is: no name, no email address and no token.
        expect(accounts()).toEqual([{ _id: me.username, provider: 'google', subject: 'google-cleo', createdAt: expect.any(Date), lastSeenAt: expect.any(Date) }]);

        const session = auth.readSession(new Request('http://x', { headers: { cookie: 'tendon_session=' + page.cookies.get('tendon_session') } }));

        expect(session?.workspace).toBe(me.username);
        expect(auth.mayUseServer(me.username)).toBe(false);

        const another = browser();

        // The start page would show them the landing page, because the browser does not send the new cookie along this way.
        expect(await another.signIn('google', cleo)).toBe('/sign-in');
        expect((await another.me()).username).toBe(me.username);

        const stranger = browser();

        await stranger.signIn('google', dan);
        expect((await stranger.me()).username).not.toBe(me.username);
    });

    test('works with GitHub, which asks for no scope and may know no name', async () => {

        const { browser, services } = await createSite();

        const page = browser();

        const url = new URL(await page.start('github'));

        expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
        expect(url.searchParams.has('scope')).toBe(false);
        expect(url.searchParams.get('prompt')).toBe('select_account');
        expect(await page.comeBack(services.agree(url.href, gil))).toBe('/sign-in');
        expect(await page.me()).toMatchObject({ name: 'gil', role: 'member', provider: 'github' });

        // It does not have to name itself, but a wrong name does not count.
        expect(await page.comeBack(services.agree(await page.start('github'), gil, { iss: 'https://github.com/login/oauth' }))).toBe('/sign-in');
        expect(await page.comeBack(services.agree(await page.start('github'), gil, { iss: GOOGLE }))).toBe('/?sign-in=refused&with=github');
    });

    test('keeps the way back in a cookie that only the callback gets', async () => {

        const { browser, services } = await createSite();

        const page = browser();

        const started = await page.post('/auth/oauth/start', { provider: 'google' });

        expect(started.headers.get('set-cookie')).toMatch(/^tendon_oauth=[^;]+; Path=\/auth\/callback; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
        expect(started.headers.get('cache-control')).toBe('no-store');

        const back = services.agree(((await started.json()) as { url: string }).url, cleo);

        const ended = await page.send(back.pathname + back.search, { fromOutside: true });

        expect(ended.status).toBe(302);
        expect(ended.headers.get('cache-control')).toBe('no-store');
        expect(ended.headers.getSetCookie()).toEqual([
            'tendon_oauth=; Path=/auth/callback; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
            expect.stringMatching(/^tendon_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/),
        ]);
    });

    test('shows a name as one short line', async () => {

        const { browser } = await createSite();

        const nameOf = async (person: object) => {

            const page = browser();

            await page.signIn('google', { sub: 'one', ...person });

            return (await page.me()).name;
        };

        expect(await nameOf({ name: '  Ana\n\tMaria \u0007\u202e ' })).toBe('Ana Maria');
        expect(await nameOf({ name: 'x'.repeat(300) })).toBe('x'.repeat(60));
        expect(await nameOf({ name: null, given_name: 'Ana' })).toBe('Ana');
        expect(await nameOf({ name: 5 })).toBe('Google user');
    });

    test('writes nothing of the answers to the log', async () => {

        const { browser, services } = await createSite();

        const page = browser();

        const [errors, logs] = [spyOn(console, 'error').mockImplementation(() => undefined), spyOn(console, 'log').mockImplementation(() => undefined)];

        const back = services.agree(await page.start('github'), gil);

        services.breakAt('access_token', () => Response.json({ error: 'incorrect_client_credentials', error_description: 'private words' }));
        await page.comeBack(back);

        const text = JSON.stringify([...errors.mock.calls, ...logs.mock.calls]);

        errors.mockRestore();
        logs.mockRestore();

        expect(text).toContain('GITHUB_CLIENT_SECRET');

        for (const secret of [back.searchParams.get('code')!, back.searchParams.get('state')!, 'github-secret', 'private words', 'incorrect_client'])
            expect(text).not.toContain(secret);
    });
});

describe('a forged or broken answer', () => {

    /** Starts with Google and comes back changed. */
    async function comeBackWith(change: (back: URL, page: ReturnType<Awaited<ReturnType<typeof createSite>>['browser']>) => void | Promise<void>) {

        const site = await createSite();

        const page = site.browser();

        const back = site.services.agree(await page.start('google', { back: '/?design=one' }), cleo);

        await change(back, page);

        const location = await page.comeBack(back);

        expect(page.cookies.has('tendon_session')).toBe(false);
        expect(site.accounts()).toEqual([]);

        return { ...site, page, location };
    }

    test('does not count with another state, and does not end the real sign-in', async () => {

        let real = '';

        const { page, location, services } = await comeBackWith((back) => {

            real = back.href;

            const state = back.searchParams.get('state')!;

            back.searchParams.set('state', state.slice(0, -1) + (state.endsWith('_') ? '-' : '_'));
        });

        expect(location).toBe('/?sign-in=expired&with=google');
        // Nobody was asked about the code.
        expect(services.calls).toEqual([]);
        expect(await page.comeBack(new URL(real))).toBe('/?design=one');
    });

    test('does not count at the callback of the other service', async () => {

        const { location, services } = await comeBackWith((back) => void (back.pathname = '/auth/callback/github'));

        expect(location).toBe('/?sign-in=expired&with=github');
        expect(services.calls).toEqual([]);
    });

    test('needs the cookie of the start', async () => {

        const { location } = await comeBackWith((_, page) => void page.cookies.clear());

        expect(location).toBe('/?sign-in=cookie&with=google');

        // Another browser cannot finish it, not even with a start of its own.
        const { services, browser } = await createSite();

        const [mine, theirs] = [browser(), browser()];

        await theirs.start('google');
        expect(await theirs.comeBack(services.agree(await mine.start('google'), cleo))).toBe('/?sign-in=expired&with=google');
    });

    test('is too late after ten minutes, with the cookie and without', async () => {

        const late = () => void setSystemTime(Date.now() + 11 * 60 * 1000);

        expect((await comeBackWith(late)).location).toBe('/?sign-in=expired&with=google');
        setSystemTime();
        expect(
            (
                await comeBackWith((_, page) => {

                    page.cookies.clear();
                    late();
                })
            ).location,
        ).toBe('/?sign-in=expired&with=google');
    });

    test('works only once, also with a copy of the cookie', async () => {

        const { browser, services } = await createSite();

        const page = browser();

        const back = services.agree(await page.start('google'), cleo);

        const copy = browser({ cookies: new Map(page.cookies) });

        expect(await page.comeBack(back)).toBe('/sign-in');
        expect(await copy.comeBack(back)).toBe('/?sign-in=expired&with=google');
        expect(copy.cookies.has('tendon_session')).toBe(false);
    });

    test('has to say that it comes from Google', async () => {

        for (const change of [(back: URL) => back.searchParams.set('iss', 'https://evil.example'), (back: URL) => back.searchParams.delete('iss')]) {

            const { location, services } = await comeBackWith(change);

            expect(location).toBe('/?design=one&sign-in=refused&with=google');
            expect(services.calls).toEqual([]);
        }
    });

    test('tells apart a person who went back and a service that refused', async () => {

        for (const [error, word] of [
            ['access_denied', 'canceled'],
            ['invalid_scope', 'refused'],
        ] as const) {

            const { location, page } = await comeBackWith((back) => {

                back.searchParams.delete('code');
                back.searchParams.set('error', error);
            });

            expect(location).toBe(`/?design=one&sign-in=${word}&with=google`);
            expect(page.cookies.has('tendon_oauth')).toBe(false);
        }

        // The state counts for these too.
        const { page, location } = await comeBackWith((back) => {

            back.searchParams.set('error', 'access_denied');
            back.searchParams.set('state', 'other');
        });

        expect(location).toBe('/?sign-in=expired&with=google');
        expect(page.cookies.has('tendon_oauth')).toBe(true);
    });

    test('counts only with a token and an ID, whatever the status says', async () => {

        const cases: [at: string, answer: () => Response, word: string][] = [
            ['token', () => Response.json({ error: 'bad_verification_code' }), 'refused'],
            ['token', () => Response.json({ access_token: '' }), 'refused'],
            ['token', () => Response.json({ access_token: { length: 5 } }), 'refused'],
            ['token', () => new Response('<h1>Sorry</h1>', { status: 502 }), 'unreachable'],
            [
                'token',
                () => {

                    throw new Error('offline');
                },
                'unreachable',
            ],
            ['userinfo', () => Response.json({ sub: 'google-cleo' }, { status: 403 }), 'refused'],
            ['userinfo', () => Response.json({ name: 'Cleo' }), 'refused'],
            ['userinfo', () => Response.json({ sub: '' }), 'refused'],
        ];

        for (const [at, answer, word] of cases) {

            const { browser, services, accounts } = await createSite();

            const page = browser();

            const back = services.agree(await page.start('google'), cleo);

            services.breakAt(at, answer);

            expect(await page.comeBack(back)).toBe(`/?sign-in=${word}&with=google`);
            expect(page.cookies.has('tendon_session')).toBe(false);
            expect(accounts()).toEqual([]);
        }
    });

    test('a cookie of one kind never passes for the other', async () => {

        const { seal, open } = createSigner(env.SESSION_SECRET);

        const content = { username: 'ana' };

        expect(open(seal(content, 'oauth'), 'oauth')?.content).toEqual(content);
        expect(open(seal(content, 'oauth'))).toBeUndefined();
        expect(open(seal(content), 'oauth')).toBeUndefined();
        expect(createSigner('other').open(seal(content))).toBeUndefined();

        const { auth, browser } = await createSite();

        const page = browser();

        await page.start('google');

        const flow = page.cookies.get('tendon_oauth')!;

        expect(auth.readSession(new Request('http://x', { headers: { cookie: 'tendon_session=' + flow } }))).toBeUndefined();

        await page.post('/auth/login', { username: 'ana', password: PASSWORD });

        const swapped = browser({ cookies: new Map([['tendon_oauth', page.cookies.get('tendon_session')!]]) });

        expect(await swapped.comeBack(new URL('https://app.example.com/auth/callback/google?code=x&state=y&iss=' + GOOGLE))).toBe('/?sign-in=expired&with=google');
    });
});

describe('the way back', () => {

    test('leads only to the start page of this server', () => {

        expect(pageAddress('/?design=one&view=2')).toBe('/?design=one&view=2');

        for (const back of [
            undefined,
            '',
            '/',
            '//evil.example',
            '/\\evil.example',
            'https://evil.example',
            '/designs',
            '/?a=\\evil',
            '/?a=1\r\nset-cookie: x',
            'javascript:alert(1)',
            '/%2f/evil.example',
            '?design=one',
        ])
            expect(pageAddress(back)).toBe('/');

        // A second try does not carry the reason of the first one along.
        expect(pageAddress('/?design=one&sign-in=expired&with=google', { 'sign-in': 'full', with: 'github' })).toBe('/?design=one&sign-in=full&with=github');
        expect(pageAddress('/?sign-in=expired&with=google')).toBe('/');
    });

    test('is checked before it is kept', async () => {

        const { browser } = await createSite();

        for (const back of ['//evil.example', '/?a=\\\\evil.example', 'https://evil.example/?a=b']) expect(await browser().signIn('google', cleo, { back })).toBe('/sign-in');
    });
});

describe('starting', () => {

    test('is refused on another address, where the way back could not end', async () => {

        const { browser } = await createSite();

        const response = await browser().send('/auth/oauth/start', { body: { provider: 'google' }, host: 'app.up.railway.example' });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'Open https://app.example.com to sign in with Google.', code: 'address' });
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    test('offers only what is set up', async () => {

        const { browser } = await createSite({ settings: { GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '' } });

        const page = browser();

        expect(await page.me()).toEqual({ error: 'Not signed in', providers: ['google'], passwords: true });
        expect((await page.post('/auth/oauth/start', { provider: 'github' })).status).toBe(404);
        expect((await page.post('/auth/oauth/start', { provider: 'evil' })).status).toBe(400);

        const { browser: open } = await createSite({ settings: { ALLOWED_USERS: '' } });

        expect(await open().me()).toEqual({ error: 'Not signed in', providers: ['google', 'github'], passwords: false });
        expect(await open().signIn('google', cleo)).toBe('/sign-in');
    });

    test('shares the limit of an address with passwords, and real sign-ins cost nothing', async () => {

        const { browser, services } = await createSite();

        const page = browser({ address: '9.9.9.9' });

        for (let i = 0; i < 15; i++) expect(await page.signIn('google', cleo)).toBe('/sign-in');

        const back = services.agree(await page.start('google'), cleo);

        const waiting = browser({ address: '9.9.9.9', cookies: new Map(page.cookies) });

        for (let i = 0; i < 19; i++) await page.start('google');

        expect((await page.post('/auth/oauth/start', { provider: 'google' })).status).toBe(429);
        expect((await page.post('/auth/login', { username: 'ana', password: PASSWORD })).status).toBe(429);
        // Whoever started in time still gets in.
        expect(await waiting.comeBack(back)).toBe('/sign-in');
        expect((await browser({ address: '8.8.8.8' }).post('/auth/oauth/start', { provider: 'google' })).status).toBe(200);
    });

    test('lets everybody in who started before anybody came back', async () => {

        const { browser, services } = await createSite();

        const people = await Promise.all(
            Array.from({ length: 20 }, async (_, i) => {

                const page = browser({ address: '9.9.9.9' });

                return { page, back: services.agree(await page.start('google'), { sub: 'person-' + i }) };
            }),
        );

        expect((await browser({ address: '9.9.9.9' }).post('/auth/oauth/start', { provider: 'google' })).status).toBe(429);

        for (const { page, back } of people) expect(await page.comeBack(back)).toBe('/sign-in');

        expect((await browser({ address: '9.9.9.9' }).post('/auth/login', { username: 'ana', password: PASSWORD })).status).toBe(200);
    });

    test('costs nothing for people who proved who they are but get no account', async () => {

        const { browser } = await createSite({ settings: { MAX_ACCOUNTS: '0' } });

        for (let i = 0; i < 21; i++) expect(await browser({ address: '9.9.9.9' }).signIn('google', { sub: 'person-' + i })).toBe('/?sign-in=full&with=google');

        expect((await browser({ address: '9.9.9.9' }).post('/auth/login', { username: 'ana', password: PASSWORD })).status).toBe(200);
    });

    test('closes the address after 20 starts that nobody finished', async () => {

        const { browser, services } = await createSite();

        const page = browser({ address: '9.9.9.9' });

        for (let i = 0; i < 5; i++) await page.start('google');

        // An answer that somebody made up proves nothing.
        for (let i = 0; i < 5; i++) expect(await page.comeBack(services.agree(await page.start('google'), cleo, { code: 'made-up' }))).toBe('/?sign-in=refused&with=google');

        for (let i = 0; i < 10; i++) {

            const back = services.agree(await page.start('google'), cleo, { code: undefined, error: 'access_denied' });

            expect(await page.comeBack(back)).toBe('/?sign-in=canceled&with=google');
        }

        expect((await page.post('/auth/oauth/start', { provider: 'google' })).status).toBe(429);
        expect((await page.post('/auth/login', { username: 'ana', password: PASSWORD })).status).toBe(429);
    });

    test('takes back one attempt per start, so wrong passwords stay counted', async () => {

        const { browser, services } = await createSite();

        const page = browser({ address: '9.9.9.9' });

        for (let i = 0; i < 19; i++) expect((await page.post('/auth/login', { username: 'guess-' + i, password: 'wrong' })).status).toBe(401);

        const back = services.agree(await page.start('google'), cleo);

        const copy = browser({ address: '9.9.9.9', cookies: new Map(page.cookies) });

        expect(await page.comeBack(back)).toBe('/sign-in');
        expect(await copy.comeBack(back)).toBe('/?sign-in=expired&with=google');

        // One place was left before, and one is left now.
        expect((await page.post('/auth/login', { username: 'guess', password: 'wrong' })).status).toBe(401);
        expect((await page.post('/auth/login', { username: 'ana', password: PASSWORD })).status).toBe(429);
    });
});

describe('admins', () => {

    test('are the GitHub accounts on the list, for as long as they are on it', async () => {

        const { auth, browser, memory } = await createSite();

        const page = browser();

        await page.signIn('github', admin);

        const { username, role } = await page.me();

        const request = new Request('http://x', { headers: { cookie: 'tendon_session=' + page.cookies.get('tendon_session') } });

        expect(role).toBe('admin');
        expect(auth.readSession(request)?.workspace).toBe('team');
        expect(auth.mayUseServer(username)).toBe(true);

        // The same number at Google is somebody else.
        const other = browser();

        await other.signIn('google', { sub: '1001', name: 'Eve' });
        expect((await other.me()).role).toBe('member');

        // The open session loses its rights with the next start of the server.
        const changed = await createSite({ memory, settings: { ADMIN_GITHUB_IDS: '1002' } });

        expect(changed.auth.readSession(request)).toMatchObject({ username, role: 'member', workspace: username });
        expect(changed.auth.mayUseServer(username)).toBe(false);
    });

    test('share the projects of the team, which nobody else reaches', async () => {

        const { browser } = await createSite();

        const [team, owner, member, other] = [browser(), browser(), browser(), browser()];

        await team.post('/auth/login', { username: 'ana', password: PASSWORD });
        await owner.signIn('github', admin);
        await member.signIn('google', cleo);
        await other.signIn('google', dan);

        for (const page of [team, member]) expect((await page.post('/trpc/design.create', {})).status).toBe(200);

        const listFor = async (page: typeof team) => ((await (await page.send('/trpc/design.list')).json()) as any).result.data.map(({ id }: { id: string }) => id) as string[];

        const [shared, own] = [await listFor(team), await listFor(member)];

        expect(shared).toHaveLength(1);
        expect(own).toHaveLength(1);
        expect(own).not.toEqual(shared);
        expect(await listFor(owner)).toEqual(shared);
        expect(await listFor(other)).toEqual([]);
        expect((await browser().send('/trpc/design.list')).status).toBe(401);
    });

    test('get in when the server is full or cannot keep strangers apart, and nobody else does', async () => {

        const full = await createSite({ settings: { MAX_ACCOUNTS: '1' } });

        expect(await full.browser().signIn('google', cleo)).toBe('/sign-in');
        expect(await full.browser().signIn('google', dan, { back: '/?design=one' })).toBe('/?design=one&sign-in=full&with=google');
        expect(await full.browser().signIn('google', cleo)).toBe('/sign-in');
        expect(await full.browser().signIn('github', admin)).toBe('/sign-in');
        expect(full.accounts()).toHaveLength(2);

        const member = full.browser();

        await member.signIn('google', cleo);

        const closed = await createSite({ memory: full.memory, takesMembers: false });

        const owner = closed.browser();

        expect(await owner.signIn('github', admin)).toBe('/sign-in');
        expect((await owner.me()).role).toBe('admin');
        expect(await closed.browser().signIn('google', cleo)).toBe('/?sign-in=full&with=google');
        expect(await closed.browser().signIn('google', dan)).toBe('/?sign-in=full&with=google');
        expect((await closed.browser({ cookies: member.cookies }).send('/auth/me')).status).toBe(401);
        expect(closed.accounts()).toHaveLength(2);
    });
});

describe('accounts', () => {

    test('are 20 new ones per hour from one address', async () => {

        const { browser } = await createSite();

        const signIn = (sub: string, address: string) => browser({ address }).signIn('google', { sub });

        for (let i = 0; i < 20; i++) expect(await signIn('person-' + i, '5.5.5.5')).toBe('/sign-in');

        expect(await signIn('person-20', '5.5.5.5')).toBe('/?sign-in=full&with=google');
        // Those who have one still get in, and so do people elsewhere.
        expect(await signIn('person-0', '5.5.5.5')).toBe('/sign-in');
        expect(await signIn('person-20', '6.6.6.6')).toBe('/sign-in');

        setSystemTime(Date.now() + 61 * 60 * 1000);
        expect(await signIn('person-21', '5.5.5.5')).toBe('/sign-in');
    });

    test('lose their session when the service is switched off', async () => {

        const { browser, memory } = await createSite();

        const page = browser();

        await page.signIn('google', cleo);

        const changed = await createSite({ memory, settings: { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' } });

        expect((await changed.browser({ cookies: page.cookies }).send('/auth/me')).status).toBe(401);
    });

    test('have no passkeys', async () => {

        const { browser } = await createSite();

        const page = browser();

        await page.signIn('google', cleo);

        for (const path of ['/auth/passkeys/options', '/auth/passkeys', '/auth/passkeys/rename', '/auth/passkeys/remove']) expect((await page.post(path)).status).toBe(403);

        expect((await page.send('/auth/passkeys')).status).toBe(403);
    });
});

describe('deleting an account', () => {

    /** What the page of this account sends, once the person typed the word. */
    const input = (username: string) => ({ username, word: 'Delete' });

    test('needs a recent sign-in to the same account, and then ends every session', async () => {

        const erased: string[] = [];

        const site = await createSite({
            async eraseAccount(id) {

                await site.auth.accounts.beginDeletion(id);
                erased.push(id);
            },
        });

        const [page, phone] = [site.browser(), site.browser()];

        await page.signIn('google', cleo);
        await phone.signIn('google', cleo);
        await site.browser().signIn('google', dan);

        const { username } = await page.me();

        expect((await page.post('/auth/account/delete', { username, word: 'yes' })).status).toBe(400);
        expect((await page.post('/auth/account/delete', { word: 'Delete' })).status).toBe(400);

        setSystemTime(Date.now() + 11 * 60 * 1000);

        const refused = await page.post('/auth/account/delete', input(username));

        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({ code: 'sign_in_again', provider: 'google' });

        // Somebody else at the service proves nothing, and does not get in either.
        expect(await page.signIn('google', dan, { confirm: true, back: '/?design=one' })).toBe('/?design=one&sign-in=other&with=google');
        expect(await page.signIn('google', { sub: 'google-new' }, { confirm: true })).toBe('/?sign-in=other&with=google');
        expect(site.accounts()).toHaveLength(2);
        expect((await page.me()).username).toBe(username);
        expect((await page.post('/auth/account/delete', input(username))).status).toBe(403);

        expect(await page.signIn('google', cleo, { confirm: true, back: '/?design=one' })).toBe('/?account=delete');

        const done = await page.post('/auth/account/delete', input(username));

        expect(done.status).toBe(200);
        expect(await done.json()).toEqual({ ok: true });
        expect(erased).toEqual([username]);

        for (const open of [page, phone]) expect((await open.send('/trpc/design.list')).status).toBe(401);

        // Not before everything is gone.
        expect(await page.signIn('google', cleo, { back: '/?design=one' })).toBe('/?design=one&sign-in=deleting&with=google');
        await site.auth.accounts.finishDeletion(username);
        expect(await page.signIn('google', cleo)).toBe('/sign-in');
        expect((await page.me()).username).not.toBe(username);
    });

    test('never hits an account that signed in later in the same browser', async () => {

        const erased: string[] = [];

        const { browser, accounts } = await createSite({ eraseAccount: async (id) => void erased.push(id) });

        const page = browser();

        await page.signIn('github', gil);

        const shown = (await page.me()).username;

        await page.post('/auth/logout');
        await page.signIn('google', cleo);

        const { username } = await page.me();

        const refused = await page.post('/auth/account/delete', input(shown));

        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code: 'other' });
        expect(erased).toEqual([]);
        expect(accounts()).toHaveLength(2);
        expect((await page.me()).username).toBe(username);

        // The team as well: a page of a member says nothing about the account that is signed in now.
        const shared = browser();

        await shared.post('/auth/login', { username: 'ana', password: PASSWORD });
        expect((await shared.post('/auth/account/delete', input(username))).status).toBe(409);
        expect(erased).toEqual([]);

        expect((await page.post('/auth/account/delete', input(username))).status).toBe(200);
        expect(erased).toEqual([username]);
    });

    test('says whether the account is closed when it breaks off', async () => {

        const errors = spyOn(console, 'error').mockImplementation(() => undefined);

        let closes = false;

        const site = await createSite({
            async eraseAccount(id) {

                if (closes) await site.auth.accounts.beginDeletion(id);
                throw new Error('The database is gone');
            },
        });

        const page = site.browser();

        await page.signIn('google', cleo);

        const { username } = await page.me();

        const answer = async () => {

            const response = await page.post('/auth/account/delete', input(username));

            expect(response.status).toBe(500);

            return response.json();
        };

        expect(await answer()).toEqual({ error: 'Your account could not be deleted. Try again later.' });
        expect((await page.send('/auth/me')).status).toBe(200);

        closes = true;
        expect(await answer()).toEqual({ error: 'Your account is closed. The server deletes the rest by itself.', code: 'closed' });
        expect((await page.send('/auth/me')).status).toBe(401);
        errors.mockRestore();
    });

    test('is not for the team, and says so when nothing can do it', async () => {

        const { browser } = await createSite();

        const [team, owner, member] = [browser(), browser(), browser()];

        await team.post('/auth/login', { username: 'ana', password: PASSWORD });
        await owner.signIn('github', admin);
        await member.signIn('google', cleo);

        for (const page of [team, owner]) {

            const response = await page.post('/auth/account/delete', input((await page.me()).username));

            expect(response.status).toBe(403);
            expect(await response.json()).toMatchObject({ code: 'team' });
        }

        expect((await member.post('/auth/account/delete', input((await member.me()).username))).status).toBe(503);
        expect((await browser().post('/auth/account/delete', input('acct:nobody'))).status).toBe(401);

        // Only who signed in with a service can prove it there again.
        expect((await team.post('/auth/oauth/start', { provider: 'google', confirm: true })).status).toBe(403);
        expect((await member.post('/auth/oauth/start', { provider: 'github', confirm: true })).status).toBe(403);
        expect((await browser().post('/auth/oauth/start', { provider: 'google', confirm: true })).status).toBe(401);
    });
});

describe('the settings', () => {

    const google = { GOOGLE_CLIENT_ID: 'id-value', GOOGLE_CLIENT_SECRET: 'secret-value' };

    test('need both values of a service and a usable address, and never appear in an error', () => {

        const refused: [Record<string, string>, string][] = [
            [{ GOOGLE_CLIENT_ID: 'id-value' }, 'GOOGLE_CLIENT_SECRET is missing'],
            [{ GITHUB_CLIENT_SECRET: 'secret-value', GITHUB_CLIENT_ID: ' ' }, 'GITHUB_CLIENT_ID is missing'],
            [google, 'PUBLIC_URL is missing'],
            [{ ...google, PUBLIC_URL: 'app.address-value.example' }, 'PUBLIC_URL must be'],
            [{ ...google, PUBLIC_URL: 'https://address-value.example/app' }, 'PUBLIC_URL must be'],
            [{ ...google, PUBLIC_URL: 'https://address-value.example/?a' }, 'PUBLIC_URL must be'],
            [{ ...google, PUBLIC_URL: 'https://me:address-value@app.example' }, 'PUBLIC_URL must be'],
            [{ ...google, PUBLIC_URL: 'ftp://address-value.example' }, 'PUBLIC_URL must be'],
            [{ ...google, PUBLIC_URL: 'http://address-value.example', NODE_ENV: 'production' }, 'PUBLIC_URL must start with https'],
        ];

        for (const [settings, reason] of refused) {

            expect(() => readOAuthSettings(settings)).toThrow(reason);

            // The same settings must never lead to a server without a sign-in.
            expect(() => createAuth(settings)).toThrow(reason);

            let message = '';

            try {

                readOAuthSettings(settings);
            } catch (error) {

                message = String(error);
            }

            expect(message).not.toMatch(/(id|secret|address)-value/);
        }
    });

    test('take the address from Railway, and http only on the own computer', () => {

        expect(readOAuthSettings({})).toBeUndefined();
        expect(readOAuthSettings({ ...google, RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.example', NODE_ENV: 'production' })?.publicUrl).toBe('https://app.up.railway.example');
        expect(readOAuthSettings({ ...google, RAILWAY_PUBLIC_DOMAIN: 'x.example', PUBLIC_URL: 'https://App.example.com/' })?.publicUrl).toBe('https://app.example.com');
        expect(readOAuthSettings({ ...google, PUBLIC_URL: 'http://localhost:5175' })?.publicUrl).toBe('http://localhost:5175');
    });
});
