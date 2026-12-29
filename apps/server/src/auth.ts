import { createHash } from 'node:crypto';

import { z } from 'zod';

import { DELETE_WORD, DeleteAccountInputZod, OAuthStartInputZod, type Account, type SignInError, type SignInProvider } from '@repo/types';

import { createAccounts, readAccountSettings } from './accounts.ts';
import { createFlows, createOAuth, nameOf, pageAddress, readOAuthSettings, type Fetch, type Flow, type Person } from './oauth.ts';
import { clientAddress, readJson } from './request.ts';
import { createSigner, readCookie } from './signed-cookies.ts';
import { createTally } from './tally.ts';
import { opensLanding } from './web.ts';

import type { Db } from 'mongodb';
import type { Identity, Workspace } from './access.ts';

// Who may sign in, and who is signed in. There are two kinds of accounts:
// - The team, with a username and a password from the environment:
//   ALLOWED_USERS="ana:<argon2 hash>;ben:<argon2 hash>"
//   Older entries carry an email instead of a name; their username is the part before the @.
//   Hashes come from `pnpm --filter @repo/server user:hash`.
// - Everybody else, with Google or GitHub (oauth.ts). They get an account on their first visit (accounts.ts).
//   Those whose GitHub ID is in ADMIN_GITHUB_IDS belong to the team as well.
// Sessions are HMAC-signed HttpOnly cookies, so removing a user from the list or rotating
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

const MAX_BODY_BYTES = 4096;

const NEW_ACCOUNTS_MS = 60 * 60 * 1000;

// Per address, so that one stranger cannot take every place for new accounts. A room of people shares one address.
const MAX_NEW_ACCOUNTS = 20;

/** How long a sign-in proves who is at the browser. Later, what lasts needs a new proof. */
export const RECENT_MS = 10 * 60 * 1000;

const NOT_SIGNED_IN = 'Not signed in';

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

export interface Session extends Account {
    /** Whose designs it opens. */
    workspace: Workspace;
    signedInAt: number;
}

const SessionZod = z.object({
    username: z.string(),
    /** Only for accounts from Google or GitHub. It is kept nowhere else. */
    name: z.string().optional(),
    exp: z.number(),
    at: z.number(),
});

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

export interface AuthOptions {
    /** Where the accounts from Google and GitHub are kept. Checking the settings needs none. */
    db?: Db;
    revocations?: SessionRevocations;
    /** False where the server cannot keep designs of strangers apart from itself. Then only admins get in. */
    takesMembers?: boolean;
    fetch?: Fetch;
}

/** Undefined where nobody signs in, which takes settings without any trace of a sign-in. */
export function createAuth(env: Readonly<Record<string, string | undefined>>, { db, revocations, takesMembers = true, fetch }: AuthOptions = {}) {

    const raw = env.ALLOWED_USERS?.trim();

    const settings = readOAuthSettings(env);

    const accounts = createAccounts(db, readAccountSettings(env));

    if (!raw && !settings) {

        if (env.REQUIRE_AUTH === '1' || env.ADMIN_GITHUB_IDS?.trim())
            throw new Error('Nobody could sign in: ALLOWED_USERS is empty, and so are GOOGLE_CLIENT_ID with GOOGLE_CLIENT_SECRET and GITHUB_CLIENT_ID with GITHUB_CLIENT_SECRET');

        return undefined;
    }

    const secret = env.SESSION_SECRET ?? '';

    if (secret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');

    const users = parseUsers(raw ?? '');

    if (raw && !users.size) throw new Error('ALLOWED_USERS has no users');

    // Unknown users still pay for one verification, so timing does not reveal who is allowed.
    const dummy = Bun.password.hashSync(crypto.randomUUID());

    const secure = env.NODE_ENV === 'production';

    const signer = createSigner(secret);

    const oauth = settings && createOAuth(settings, fetch);

    const flows = createFlows(signer, { secure });

    const failures = createTally(WINDOW_MS);

    const newAccounts = createTally(NEW_ACCOUNTS_MS);

    const revoked = new Set<string>();

    let checking = 0;

    function revocationId(signature: string) {

        return createHash('sha256').update(signature).digest('base64url');
    }

    /**
     * The ID an authenticator files this user's passkeys under. Stable, so a device replaces
     * its old key instead of piling up new ones, and it says nothing about the person. The
     * line break keeps it apart from cookie payloads, which cannot contain one.
     */
    function userHandle(username: string) {

        return signer.sign('user-handle\n' + username);
    }

    /** What an account may do right now; undefined when it does not exist or may not be here. */
    function rightsOf(username: string): Pick<Session, 'role' | 'provider' | 'workspace'> | undefined {

        if (users.has(username)) return { role: 'admin', workspace: 'team' };

        const account = accounts.get(username);

        // A service that was switched off lets nobody in any more.
        if (!account || !oauth?.providers.includes(account.provider)) return undefined;

        const { _id, provider } = account;

        if (accounts.isAdmin(account)) return { role: 'admin', provider, workspace: 'team' };

        return takesMembers ? { role: 'member', provider, workspace: _id } : undefined;
    }

    function verifyCookie(request: Request) {

        const opened = signer.open(readCookie(request, COOKIE) ?? '');

        const content = SessionZod.safeParse(opened?.content).data;

        if (!opened || !content || content.exp * 1000 < Date.now() || revoked.has(revocationId(opened.signature))) return undefined;

        return { ...content, signature: opened.signature };
    }

    /** Who sent a request. The rights are worked out on every call, so they follow the settings and not the cookie. */
    function readSession(request: Request): Session | undefined {

        const cookie = verifyCookie(request);

        const rights = cookie && rightsOf(cookie.username);

        if (!rights) return undefined;

        const { username, name = username, at } = cookie;

        return { username, name, ...rights, signedInAt: at * 1000 };
    }

    /** What the app has to know about who sent a request. */
    function identify(request: Request): Identity | undefined {

        const session = readSession(request);

        return session && { user: session.username, workspace: session.workspace };
    }

    function publicView({ username, name, role, provider }: Session): Account {

        return { username, name, role, ...(provider ? { provider } : {}) };
    }

    async function restore() {

        if (db) await accounts.load();

        for (const id of (await revocations?.load()) ?? []) revoked.add(id);
    }

    function cookieHeader(value: string, maxAge: number) {

        return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    }

    /**
     * Counts a sign-in attempt before it is checked, so parallel guesses cannot all slip
     * through. Every way to sign in shares the limit per address. Undefined over the limit.
     */
    function startAttempt(request: Request, name?: string) {

        const address = 'ip:' + clientAddress(request);

        const pair = name === undefined ? undefined : 'login:' + name + '|' + address;

        if (failures.count(address) >= MAX_ADDRESS_FAILURES || (pair && failures.count(pair) >= MAX_FAILURES)) return undefined;

        failures.add(address);

        if (pair) failures.add(pair);

        return {
            /** Takes it back, because it turned out to be a real sign-in. */
            succeed() {

                if (pair) failures.clear(pair);
                failures.undo(address);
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

    function sessionCookie(content: { username: string; name?: string }) {

        const at = Math.floor(Date.now() / 1000);

        // The ID keeps two sign-ins in the same second apart, so signing out of one leaves the other.
        return cookieHeader(signer.seal({ ...content, exp: at + SESSION_SECONDS, at, id: crypto.randomUUID() }), SESSION_SECONDS);
    }

    /** Signs in somebody from ALLOWED_USERS. Callers must have proven who the user is. */
    function startSession(username: string) {

        if (!users.has(username)) throw new Error('Unknown user');

        return Response.json({ username, name: username, role: 'admin' } satisfies Account, { headers: { 'set-cookie': sessionCookie({ username }) } });
    }

    async function login(request: Request) {

        const json = await readJson(request, MAX_BODY_BYTES);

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

        if (session) return Response.json(publicView(session));

        return Response.json({ error: NOT_SIGNED_IN, providers: oauth?.providers ?? [], passwords: users.size > 0 }, { status: 401 });
    }

    /** Answers with the page of Google or GitHub where the person agrees. */
    async function startOAuth(request: Request) {

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = OAuthStartInputZod.safeParse(json.body);

        if (!parsed.success) return Response.json({ error: 'Choose Google or GitHub.' }, { status: 400 });

        const { provider, back, confirm } = parsed.data;

        const name = nameOf(provider);

        if (!oauth?.providers.includes(provider))
            return Response.json({ error: `Signing in with ${name} is not available here.`, code: 'off' satisfies SignInError }, { status: 404 });

        // The way back leads to PUBLIC_URL, where the browser would not send the cookie of another address.
        if (request.headers.get('host')?.toLowerCase() !== new URL(oauth.publicUrl).host)
            return Response.json({ error: `Open ${oauth.publicUrl} to sign in with ${name}.`, code: 'address' }, { status: 400 });

        const session = confirm && readSession(request);

        if (confirm && !session) return Response.json({ error: NOT_SIGNED_IN }, { status: 401 });

        if (session && session.provider !== provider) return Response.json({ error: `You did not sign in with ${name}.` }, { status: 403 });

        if (!startAttempt(request)) return Response.json({ error: TOO_MANY_ATTEMPTS, code: 'busy' satisfies SignInError }, { status: 429 });

        const { flow, cookie } = flows.begin({ provider, back, account: session ? session.username : undefined });

        return Response.json({ url: oauth.addressOf(flow) }, { headers: { 'set-cookie': cookie } });
    }

    /** Where Google or GitHub sends the browser. The address holds a code, so it is never logged and always left at once. */
    async function finishOAuth(request: Request, provider: SignInProvider) {

        const answer = new URL(request.url).searchParams;

        const flow = flows.redeem(request, provider, answer.get('state') ?? '');

        function leave(location: string, ...cookies: string[]) {

            const headers = new Headers({ location });

            for (const cookie of cookies) headers.append('set-cookie', cookie);

            return new Response(null, { status: 302, headers });
        }

        const refuse = (error: SignInError, back?: string, ...cookies: string[]) => leave(pageAddress(back, { 'sign-in': error, with: provider }), ...cookies);

        // Whoever sends a browser here with a made-up answer ends nothing, so the cookie stays.
        if ('refused' in flow) return refuse(flow.refused);

        const result = await oauthSession(request, flow, answer);

        if ('refused' in result) return refuse(result.refused, flow.back, flows.end());

        const next = flow.account ? '/?account=delete' : flow.back;

        // To the browser this way still starts at the page of the service, so it does not send the strict cookie along,
        // and the start page would take the person for a visitor.
        return leave(opensLanding(next) ? '/sign-in' : next, flows.end(), result.cookie);
    }

    async function oauthSession(request: Request, flow: Flow, answer: URLSearchParams): Promise<{ cookie: string } | { refused: SignInError }> {

        if (!oauth?.providers.includes(flow.provider)) return { refused: 'off' };

        const error = answer.get('error');

        if (error === 'access_denied') return { refused: 'canceled' };

        if (error !== null) {

            console.error(`A sign-in was refused on the page of ${nameOf(flow.provider)}. If this repeats, check the callback address registered there.`);

            return { refused: 'refused' };
        }

        const person = await oauth.identify(flow, answer);

        if ('refused' in person) return person;

        // The start was counted, and it ends only once. Whoever proved who they are did not guess, also when there is no account for them.
        failures.undo('ip:' + clientAddress(request));

        const account = flow.account ? accounts.find(person) : await openAccount(request, person);

        if (flow.account && account?._id !== flow.account) return { refused: 'other' };

        if (!account || !rightsOf(account._id)) return { refused: accounts.find(person)?.deletingAt ? 'deleting' : 'full' };

        return { cookie: sessionCookie({ username: account._id, name: person.name }) };
    }

    /** The account of a person, a new one only within the limits; undefined when there is none for them. */
    async function openAccount(request: Request, person: Person) {

        // Without this a stranger would leave a record that nobody can use.
        if (!takesMembers && !accounts.isAdmin(person)) return undefined;

        const address = clientAddress(request);

        function mayCreate() {

            if (newAccounts.count(address) >= MAX_NEW_ACCOUNTS) return false;
            newAccounts.add(address);

            return true;
        }

        return accounts.signIn(person, mayCreate).catch(() => {

            console.error('Could not store a new account. Check the database.');

            return undefined;
        });
    }

    /** Deletes the account of the person who asks, with everything in it. `erase` is missing where nothing can do that. */
    async function deleteAccount(request: Request, erase: ((id: string) => Promise<void>) | undefined) {

        const session = readSession(request);

        if (!session) return Response.json({ error: NOT_SIGNED_IN }, { status: 401 });

        const { username, provider, role, signedInAt } = session;

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = DeleteAccountInputZod.safeParse(json.body);

        if (!parsed.success) return Response.json({ error: `Type ${DELETE_WORD} to delete your account.` }, { status: 400 });

        // An open window may still show the account that was signed in before this one.
        if (parsed.data.username !== username)
            return Response.json({ error: 'Another account is signed in now, so nothing was deleted.', code: 'other' satisfies SignInError }, { status: 409 });

        if (!provider || role === 'admin') return Response.json({ error: 'This account belongs to the team, and so do its projects.', code: 'team' }, { status: 403 });

        // Whoever finds the browser unlocked must not be able to delete everything.
        if (Date.now() - signedInAt > RECENT_MS)
            return Response.json(
                { error: `For your safety, sign in with ${nameOf(provider)} again before you delete the account.`, code: 'sign_in_again', provider },
                { status: 403 },
            );

        if (!erase) return Response.json({ error: 'Accounts cannot be deleted here right now. Try again later.' }, { status: 503 });

        try {

            await erase(username);
        } catch (error) {

            console.error('Could not delete an account completely (' + (error instanceof Error ? error.name : 'unknown error') + ').');

            // A closed account is found again and deleted by the clean-up, and its owner can no longer sign in to repeat it.
            return accounts.get(username)
                ? Response.json({ error: 'Your account could not be deleted. Try again later.' }, { status: 500 })
                : Response.json({ error: 'Your account is closed. The server deletes the rest by itself.', code: 'closed' }, { status: 500 });
        }

        return Response.json({ ok: true }, { headers: { 'set-cookie': cookieHeader('', 0) } });
    }

    /** One line for each way to sign in, for the log. */
    function ways() {

        return [...(users.size ? ['a username and password'] : []), ...(oauth?.providers ?? []).map(nameOf)].map((way) => 'Sign-in with ' + way + ' is on.');
    }

    return {
        login,
        logout,
        me,
        startOAuth,
        finishOAuth,
        deleteAccount,
        readSession,
        identify,
        restore,
        startSession,
        startAttempt,
        checkPassword,
        userHandle,
        accounts,
        ways,
        /** Whether somebody signs in with a password, which passkeys need. */
        isAllowed: (username: string) => users.has(username),
        /** Whether somebody may use the AI provider this server pays for. */
        mayUseServer: (username: string) => rightsOf(username)?.role === 'admin',
    };
}
