import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { clientAddress, readJson } from './request.ts';

// Username + password login against an allowlist kept in the environment:
// ALLOWED_USERS="ana:<argon2 hash>;ben:<argon2 hash>"
// Older entries carry an email instead of a name; their username is the part before the @.
// Hashes come from `pnpm --filter @repo/server user:hash`. Sessions are
// HMAC-signed HttpOnly cookies, so removing a user from the list or rotating
// SESSION_SECRET ends their session. Signing out also revokes that cookie on the
// server, so a copied cookie stops working too.

const COOKIE = 'tendon_session';

const SESSION_SECONDS = 7 * 24 * 60 * 60;

const WINDOW_MS = 15 * 60 * 1000;

// Five wrong passwords per address and user, and twenty per address across all users.
// Keying on the address too means a stranger cannot lock an allowed user out from elsewhere.
const MAX_FAILURES = 5;

const MAX_ADDRESS_FAILURES = 20;

// Each check holds 64 MiB of argon2 memory, so only a few run at once.
const MAX_CHECKS = 4;

const MAX_LOGIN_BYTES = 4096;

export const TOO_MANY_ATTEMPTS = 'Too many attempts. Try again in 15 minutes.';

export const PasswordZod = z.string().min(1).max(256);

// Long enough for a full email, which users of older entries may still type.
const LoginZod = z.object({ username: z.string().trim().toLowerCase().min(1).max(254), password: PasswordZod });

const USERNAME = /^[a-z0-9._+-]{1,40}$/;

export type Auth = NonNullable<ReturnType<typeof createAuth>>;

/** Keeps revoked sessions across restarts. Entries can be dropped once they expire. */
export interface SessionRevocations {
    load(): Promise<string[]>;
    save(id: string, expiresAt: Date): Promise<void>;
}

/** The username of an ALLOWED_USERS name, which is a username or an email; undefined when it is not usable. */
export function usernameOf(name: string) {

    const username = name.trim().toLowerCase().split('@')[0] ?? '';

    return USERNAME.test(username) ? username : undefined;
}

function parseUsers(raw: string) {

    const users = new Map<string, { hash: string; email?: string }>();

    for (const [index, entry] of raw.split(';').entries()) {

        const trimmed = entry.trim();

        if (!trimmed) continue;

        const split = trimmed.indexOf(':');

        const name = trimmed.slice(0, Math.max(split, 0)).trim().toLowerCase();

        const username = usernameOf(name);

        const hash = trimmed.slice(split + 1).trim();

        // Entries are named by position only, so nothing from the variable reaches the logs.
        if (split < 1 || !hash.startsWith('$argon2')) throw new Error(`ALLOWED_USERS has an invalid entry at position ${index + 1}`);

        if (!username) throw new Error(`ALLOWED_USERS entry ${index + 1} needs a username of 1 to 40 letters, digits, dots, dashes, underscores or plus signs`);

        if (users.has(username)) throw new Error(`ALLOWED_USERS entry ${index + 1} repeats the username of an earlier entry`);

        users.set(username, { hash, ...(name.includes('@') ? { email: name } : {}) });
    }

    return users;
}

/** The usernames in ALLOWED_USERS, which is empty where nobody signs in. */
export function usernamesIn(raw: string) {

    return [...parseUsers(raw).keys()];
}

export function createAuth(env: Readonly<Record<string, string | undefined>>, revocations?: SessionRevocations) {

    const raw = env.ALLOWED_USERS?.trim();

    if (!raw) {

        if (env.REQUIRE_AUTH === '1') throw new Error('REQUIRE_AUTH is set but ALLOWED_USERS is empty');

        return undefined;
    }

    const secret = env.SESSION_SECRET ?? '';

    if (secret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');

    const users = parseUsers(raw);

    if (!users.size) throw new Error('ALLOWED_USERS has no users');

    // Unknown users still pay for one verification, so timing does not reveal who is allowed.
    const dummy = Bun.password.hashSync(crypto.randomUUID());

    const failures = new Map<string, number[]>();

    const revoked = new Set<string>();

    let checking = 0;

    const secure = env.NODE_ENV === 'production';

    // Forget expired failures so the map cannot grow without bound.
    setInterval(() => {

        const now = Date.now();

        for (const [key, times] of failures) {

            const recent = times.filter((time) => now - time < WINDOW_MS);

            if (recent.length) failures.set(key, recent);
            else failures.delete(key);
        }
    }, 60_000).unref();

    function revocationId(signature: string) {

        return createHash('sha256').update(signature).digest('base64url');
    }

    function sign(payload: string) {

        return createHmac('sha256', secret).update(payload).digest('base64url');
    }

    /**
     * The ID an authenticator files this user's passkeys under. Stable, so a device replaces
     * its old key instead of piling up new ones, and it says nothing about the person. The
     * line break keeps it apart from cookie payloads, which cannot contain one.
     */
    function userHandle(username: string) {

        return sign('user-handle\n' + username);
    }

    function verifyCookie(request: Request) {

        const cookie = request.headers.get('cookie') ?? '';

        const value = cookie
            .split(';')
            .map((part) => part.trim())
            .find((part) => part.startsWith(COOKIE + '='))
            ?.slice(COOKIE.length + 1);

        if (!value) return undefined;

        const [payload, signature] = value.split('.');

        if (!payload || !signature) return undefined;

        const expected = Buffer.from(sign(payload));

        const actual = Buffer.from(signature);

        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;

        try {

            const { username, exp, at } = z.object({ username: z.string(), exp: z.number(), at: z.number() }).parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));

            if (exp * 1000 < Date.now() || !users.has(username) || revoked.has(revocationId(signature))) return undefined;

            return { username, exp, at, signature };
        } catch {

            return undefined;
        }
    }

    function readSession(request: Request) {

        const session = verifyCookie(request);

        return session && { username: session.username, signedInAt: session.at * 1000 };
    }

    async function restore() {

        for (const id of (await revocations?.load()) ?? []) revoked.add(id);
    }

    function cookieHeader(value: string, maxAge: number) {

        return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    }

    function recent(key: string) {

        const now = Date.now();

        return (failures.get(key) ?? []).filter((time) => now - time < WINDOW_MS).length;
    }

    function fail(key: string) {

        failures.set(key, [...(failures.get(key) ?? []), Date.now()]);
    }

    /** Undoes one counted attempt that turned out to be a real sign-in. */
    function forgive(key: string) {

        const remaining = (failures.get(key) ?? []).slice(0, -1);

        if (remaining.length) failures.set(key, remaining);
        else failures.delete(key);
    }

    /**
     * Counts a sign-in attempt before it is checked, so parallel guesses cannot all slip
     * through. Passwords and passkeys share the limit per address. Undefined over the limit.
     */
    function startAttempt(request: Request, name?: string) {

        const address = 'ip:' + clientAddress(request);

        const pair = name === undefined ? undefined : 'login:' + name + '|' + address;

        if (recent(address) >= MAX_ADDRESS_FAILURES || (pair && recent(pair) >= MAX_FAILURES)) return undefined;

        fail(address);

        if (pair) fail(pair);

        return {
            succeed() {

                if (pair) failures.delete(pair);
                forgive(address);
            },
        };
    }

    /** Checks a password under the shared limits. `name` is a username or the full email of an entry. */
    async function checkPassword(request: Request, name: string, password: string): Promise<{ username: string } | { status: 401 | 429; error: string }> {

        // An email counts against the username it stands for, known or not, so trying both
        // forms gives no extra guesses and does not reveal which email belongs to a user.
        const counted = name.split('@')[0] ?? '';

        if (checking >= MAX_CHECKS) return { status: 429, error: 'Too many sign-ins at once. Try again in a moment.' };

        const attempt = startAttempt(request, counted);

        if (!attempt) return { status: 429, error: TOO_MANY_ATTEMPTS };

        const user = users.get(counted);

        const hash = user && (name === counted || name === user.email) ? user.hash : undefined;

        checking++;

        let valid = false;

        try {

            valid = await Bun.password.verify(password, hash ?? dummy);
        } finally {

            checking--;
        }

        if (!hash || !valid) return { status: 401, error: 'Wrong username or password.' };

        attempt.succeed();

        return { username: counted };
    }

    /** Answers with the session cookie. Callers must have proven who the user is. */
    function startSession(username: string) {

        if (!users.has(username)) throw new Error('Unknown user');

        const at = Math.floor(Date.now() / 1000);

        // The ID keeps two sign-ins in the same second apart, so signing out of one leaves the other.
        const payload = Buffer.from(JSON.stringify({ username, exp: at + SESSION_SECONDS, at, id: crypto.randomUUID() })).toString('base64url');

        return Response.json({ username }, { headers: { 'set-cookie': cookieHeader(payload + '.' + sign(payload), SESSION_SECONDS) } });
    }

    async function login(request: Request) {

        const json = await readJson(request, MAX_LOGIN_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = LoginZod.safeParse(json.body);

        if (!parsed.success) return Response.json({ error: 'Enter your username and password.' }, { status: 400 });

        const result = await checkPassword(request, parsed.data.username, parsed.data.password);

        return 'error' in result ? Response.json({ error: result.error }, { status: result.status }) : startSession(result.username);
    }

    async function logout(request: Request) {

        const session = verifyCookie(request);

        if (session) {

            const id = revocationId(session.signature);

            revoked.add(id);
            await revocations?.save(id, new Date(session.exp * 1000)).catch(() => console.error('Could not store a sign-out; it lasts until the server restarts.'));
        }

        return Response.json({ ok: true }, { headers: { 'set-cookie': cookieHeader('', 0) } });
    }

    function me(request: Request) {

        const session = readSession(request);

        return session ? Response.json({ username: session.username }) : Response.json({ error: 'Not signed in' }, { status: 401 });
    }

    return { login, logout, me, readSession, restore, startSession, startAttempt, checkPassword, userHandle, isAllowed: (username: string) => users.has(username) };
}
