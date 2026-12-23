import { createHmac } from 'node:crypto';

import { describe, expect, test } from 'bun:test';

import { createAuth, usernameOf, type Auth } from './auth.ts';

const hash = Bun.password.hashSync('correct horse battery');

const env = { ALLOWED_USERS: `ana:${hash};ben@example.com:${hash}`, SESSION_SECRET: 'x'.repeat(40) };

function login(auth: Auth, username: string, password: string, ip = '1.1.1.1') {

    return auth.login(
        new Request('http://test/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
            body: JSON.stringify({ username, password }),
        }),
    );
}

function withCookie(setCookie: string | null) {

    return new Request('http://test/trpc/x', { headers: { cookie: (setCookie ?? '').split(';')[0] } });
}

describe('auth', () => {

    test('is off without users and refuses to start when required', () => {

        expect(createAuth({})).toBeUndefined();
        expect(() => createAuth({ REQUIRE_AUTH: '1' })).toThrow('ALLOWED_USERS is empty');
        expect(() => createAuth({ ...env, SESSION_SECRET: 'short' })).toThrow('SESSION_SECRET');
        // Somebody who names admins expects a sign-in.
        expect(() => createAuth({ ADMIN_GITHUB_IDS: '1001' })).toThrow('GITHUB_CLIENT_ID');
    });

    test('works with a service alone, and never turns into a server without a sign-in', () => {

        const service = { GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret', PUBLIC_URL: 'https://app.example.com', SESSION_SECRET: env.SESSION_SECRET };

        expect(createAuth({ ...service, REQUIRE_AUTH: '1' })?.ways()).toEqual(['Sign-in with GitHub is on.']);
        expect(createAuth({ ...service, ...env })?.ways()).toEqual(['Sign-in with a username and password is on.', 'Sign-in with GitHub is on.']);

        for (const broken of [{ SESSION_SECRET: '' }, { GITHUB_CLIENT_SECRET: '' }, { PUBLIC_URL: '' }, { ADMIN_GITHUB_IDS: 'owner' }, { MAX_ACCOUNTS: 'many' }])
            expect(() => createAuth({ ...service, ...broken })).toThrow(Object.keys(broken)[0]);
    });

    test('signs in an allowed user and reads the session', async () => {

        const auth = createAuth(env)!;

        const response = await login(auth, ' ANA ', 'correct horse battery');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ username: 'ana', name: 'ana', role: 'admin' });

        const cookie = withCookie(response.headers.get('set-cookie'));

        expect(auth.readSession(cookie)?.username).toBe('ana');
        expect(Date.now() - auth.readSession(cookie)!.signedInAt).toBeLessThan(5000);
        expect(await auth.me(cookie).json()).toEqual({ username: 'ana', name: 'ana', role: 'admin' });
        expect(auth.readSession(cookie)?.workspace).toBe('team');
        expect(auth.mayUseServer('ana')).toBe(true);
        expect(auth.mayUseServer('eve')).toBe(false);
    });

    test('rejects wrong passwords, unknown users and forged cookies', async () => {

        const auth = createAuth(env)!;

        expect((await login(auth, 'ana', 'wrong')).status).toBe(401);
        expect((await login(auth, 'eve', 'correct horse battery')).status).toBe(401);

        const good = (await login(auth, 'ana', 'correct horse battery', '2.2.2.2')).headers.get('set-cookie')!;

        const [payload] = good.split(';')[0].split('=')[1].split('.');

        const forged = Buffer.from(JSON.stringify({ username: 'ana', exp: 9999999999, at: 1 })).toString('base64url');

        expect(auth.readSession(withCookie(`tendon_session=${forged}.${payload}`))).toBeUndefined();
        expect(auth.readSession(withCookie(null))).toBeUndefined();
    });

    test('limits repeated failures', async () => {

        const auth = createAuth(env)!;

        for (let i = 0; i < 5; i++) await login(auth, 'ana', 'wrong', '3.3.3.3');

        expect((await login(auth, 'ana', 'correct horse battery', '3.3.3.3')).status).toBe(429);
    });

    test('counts parallel guesses and ignores a spoofed first forwarded address', async () => {

        const auth = createAuth(env)!;

        const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => login(auth, 'ana', 'wrong', `10.0.0.${i}, 4.4.4.4`)));

        expect(burst.filter((response) => response.status === 401).length).toBeLessThanOrEqual(5);
        expect(burst.some((response) => response.status === 429)).toBe(true);
    });

    test('a stranger cannot lock an allowed user out from another address', async () => {

        const auth = createAuth(env)!;

        for (let i = 0; i < 5; i++) await login(auth, 'ana', 'wrong', '5.5.5.5');

        expect((await login(auth, 'ana', 'correct horse battery', '6.6.6.6')).status).toBe(200);
    });

    test('refuses oversized and non-JSON sign-ins', async () => {

        const auth = createAuth(env)!;

        const large = await auth.login(
            new Request('http://test/auth/login', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ username: 'ana', password: 'x', pad: 'x'.repeat(10_000) }),
            }),
        );

        const simple = await auth.login(
            new Request('http://test/auth/login', {
                method: 'POST',
                headers: { 'content-type': 'text/plain;x=application/json' },
                body: JSON.stringify({ username: 'ana', password: 'correct horse battery' }),
            }),
        );

        expect(large.status).toBe(413);
        expect(simple.status).toBe(415);
    });

    test('signing out revokes the cookie, also after a restart', async () => {

        const saved: string[] = [];

        const revocations = { load: async () => saved, save: async (id: string) => void saved.push(id) };

        const auth = createAuth(env, { revocations })!;

        const cookie = (await login(auth, 'ana', 'correct horse battery', '7.7.7.7')).headers.get('set-cookie');

        expect(auth.readSession(withCookie(cookie))?.username).toBe('ana');
        await auth.logout(withCookie(cookie));
        expect(auth.readSession(withCookie(cookie))).toBeUndefined();

        const restarted = createAuth(env, { revocations })!;

        await restarted.restore();
        expect(restarted.readSession(withCookie(cookie))).toBeUndefined();
    });

    test('signing out of one device leaves another that signed in at the same moment', async () => {

        const auth = createAuth(env)!;

        const [first, second] = [auth.startSession('ana'), auth.startSession('ana')].map((response) => response.headers.get('set-cookie'));

        await auth.logout(withCookie(first!));
        expect(auth.readSession(withCookie(first!))).toBeUndefined();
        expect(auth.readSession(withCookie(second!))?.username).toBe('ana');
    });

    test('an entry with an email signs in under the part before the @, and still accepts the full email', async () => {

        const auth = createAuth(env)!;

        for (const name of ['ben', 'Ben@Example.com']) {

            const response = await login(auth, name, 'correct horse battery');

            expect(response.status).toBe(200);

            // The email never leaves the server.
            expect(await response.json()).toEqual({ username: 'ben', name: 'ben', role: 'admin' });
            expect(atob(response.headers.get('set-cookie')!.split('=')[1].split('.')[0])).not.toContain('@');
        }

        // Another domain, or an email for an entry that has none, is an unknown user.
        expect((await login(auth, 'ben@evil.example', 'correct horse battery')).status).toBe(401);
        expect((await login(auth, 'ana@example.com', 'correct horse battery')).status).toBe(401);
    });

    test('a plus in the username makes a separate user everywhere', async () => {

        const auth = createAuth({ ...env, ALLOWED_USERS: `ana:${hash};ana+cad@example.com:${hash}` })!;

        for (const name of ['ana+cad', 'ana+cad@example.com']) {

            const response = await login(auth, name, 'correct horse battery', '11.0.0.1');

            expect(await response.json()).toMatchObject({ username: 'ana+cad' });
            expect(auth.readSession(withCookie(response.headers.get('set-cookie')))?.username).toBe('ana+cad');
        }

        expect(auth.userHandle('ana+cad')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(auth.userHandle('ana+cad')).not.toBe(auth.userHandle('ana'));

        // Their wrong passwords are counted apart.
        for (let i = 0; i < 5; i++) await login(auth, 'ana+cad', 'wrong', '11.0.0.2');

        expect((await login(auth, 'ana+cad', 'correct horse battery', '11.0.0.2')).status).toBe(429);
        expect((await login(auth, 'ana', 'correct horse battery', '11.0.0.2')).status).toBe(200);
    });

    test('a username and its email share one limit', async () => {

        const auth = createAuth(env)!;

        for (const name of ['ben', 'ben@example.com', 'ben', 'ben@example.com', 'ben@other.example']) expect((await login(auth, name, 'wrong', '8.8.8.8')).status).toBe(401);

        expect((await login(auth, 'ben', 'correct horse battery', '8.8.8.8')).status).toBe(429);
        expect((await login(auth, 'ben@example.com', 'correct horse battery', '8.8.8.8')).status).toBe(429);
    });

    test('limits one address across all users', async () => {

        const auth = createAuth(env)!;

        for (let i = 0; i < 20; i++) expect((await login(auth, 'user' + i, 'wrong', '9.9.9.9')).status).toBe(401);

        expect((await login(auth, 'ana', 'correct horse battery', '9.9.9.9')).status).toBe(429);
    }, 20_000);

    test('refuses to start with two entries for one username or an unusable name, without repeating the entry', () => {

        const start = (users: string) => () => createAuth({ ...env, ALLOWED_USERS: users });

        expect(start(`ana@a.example:${hash};ana@b.example:${hash}`)).toThrow('ALLOWED_USERS entry 2 repeats the username of an earlier entry');
        expect(start(`ANA:${hash};ana@b.example:${hash}`)).toThrow('repeats');
        expect(start(`ana+cad@a.example:${hash};ana+cad:${hash}`)).toThrow('ALLOWED_USERS entry 2 repeats the username of an earlier entry');
        expect(start(`ana smith:${hash}`)).toThrow('ALLOWED_USERS entry 1 needs a username');
        expect(start(`${'a'.repeat(41)}:${hash}`)).toThrow('needs a username');
        // Nobody in the team can pass for an account of a service.
        expect(start(`acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f:${hash}`)).toThrow('position 1');
        expect(start('ana:plain-password')).toThrow('ALLOWED_USERS has an invalid entry at position 1');
        expect(start(hash)).toThrow('position 1');

        for (const users of [`ana@a.example:${hash};ana@b.example:${hash}`, `ana smith:${hash}`, hash]) {

            let message = '';

            try {

                start(users)();
            } catch (error) {

                message = String(error);
            }

            expect(message).toContain('ALLOWED_USERS');
            expect(message).not.toContain('argon2');
            expect(message).not.toContain('ana');
        }
    });

    test('usernames are lowercase and limited to letters, digits, dot, dash, underscore and plus', () => {

        expect(usernameOf('Ana.B-c_9')).toBe('ana.b-c_9');
        expect(usernameOf('ana@example.com')).toBe('ana');
        expect(usernameOf('Ana+CAD@example.com')).toBe('ana+cad');
        expect(usernameOf('ana%cad@example.com')).toBeUndefined();
        expect(usernameOf('ana cad')).toBeUndefined();
        expect(usernameOf('acct:ana')).toBeUndefined();
        expect(usernameOf('@example.com')).toBeUndefined();
    });

    test('a session from before accounts of services goes on, and nobody has an account that is not stored', () => {

        const auth = createAuth(env)!;

        const cookieOf = (username: string) => {

            const payload = Buffer.from(JSON.stringify({ username, exp: 9999999999, at: 1, id: 'one' })).toString('base64url');

            return withCookie(`tendon_session=${payload}.${createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url')}`);
        };

        expect(auth.readSession(cookieOf('ana'))).toEqual({ username: 'ana', name: 'ana', role: 'admin', workspace: 'team', signedInAt: 1000 });
        expect(auth.readSession(cookieOf('acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f'))).toBeUndefined();
        expect(auth.readSession(cookieOf('team'))).toBeUndefined();
    });

    test('a cookie from before usernames is no longer valid', async () => {

        const auth = createAuth(env)!;

        const payload = Buffer.from(JSON.stringify({ email: 'ben@example.com', exp: 9999999999 })).toString('base64url');

        const signature = createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');

        expect(auth.readSession(withCookie(`tendon_session=${payload}.${signature}`))).toBeUndefined();
    });

    test('a removed user loses the session', async () => {

        const cookie = (await login(createAuth(env)!, 'ana', 'correct horse battery')).headers.get('set-cookie');

        expect(createAuth({ ...env, ALLOWED_USERS: `ben:${hash}` })!.readSession(withCookie(cookie))).toBeUndefined();
    });
});
