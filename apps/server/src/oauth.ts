import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { SignInProviderZod, type SignInError, type SignInProvider } from '@repo/types';

import { readCookie, type Signer } from './signed-cookies.ts';
import { timeLimit } from './time-limit.ts';

import type { Subject } from './accounts.ts';

// Signing in with Google or GitHub: authorization code with PKCE and state, over plain fetch. A service is
// asked only who somebody is. Its tokens are dropped as soon as the ID and the name are read, and nothing it
// answers reaches the log.

type Env = Readonly<Record<string, string | undefined>>;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Person extends Subject {
    name: string;
}

interface Service {
    name: string;
    clientId: string;
    clientSecret: string;
    authorize: string;
    token: string;
    user: string;
    scope?: string;
    issuer: string;
    /** Google promises to name itself in every answer. GitHub does not say so in its guide. */
    alwaysNamesIssuer: boolean;
    /** Only the ID and the name leave the answer, whatever else is in it. */
    person: z.ZodType<{ subject: string; name: string }>;
}

const LONGEST_NAME = 60;

/** One readable line for a page and a cookie; empty when nothing is left of it. */
function cleanName(name: string | null | undefined) {

    const line = (name ?? '')
        .replace(/[\p{Z}\s]+/gu, ' ')
        .replace(/\p{C}/gu, '')
        .trim();

    return [...line].slice(0, LONGEST_NAME).join('').trim();
}

const NameZod = z.string().nullish().catch(undefined);

const SERVICES: Record<SignInProvider, Service> = {
    google: {
        name: 'Google',
        clientId: 'GOOGLE_CLIENT_ID',
        clientSecret: 'GOOGLE_CLIENT_SECRET',
        authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: 'https://oauth2.googleapis.com/token',
        user: 'https://openidconnect.googleapis.com/v1/userinfo',
        scope: 'openid profile',
        issuer: 'https://accounts.google.com',
        alwaysNamesIssuer: true,
        person: z
            .object({ sub: z.string().min(1).max(255), name: NameZod, given_name: NameZod })
            .transform(({ sub, name, given_name }) => ({ subject: sub, name: cleanName(name) || cleanName(given_name) || 'Google user' })),
    },
    github: {
        name: 'GitHub',
        clientId: 'GITHUB_CLIENT_ID',
        clientSecret: 'GITHUB_CLIENT_SECRET',
        authorize: 'https://github.com/login/oauth/authorize',
        token: 'https://github.com/login/oauth/access_token',
        user: 'https://api.github.com/user',
        issuer: 'https://github.com/login/oauth',
        alwaysNamesIssuer: false,
        person: z
            .object({ id: z.int().positive(), login: NameZod, name: NameZod })
            .transform(({ id, login, name }) => ({ subject: String(id), name: cleanName(name) || cleanName(login) || 'GitHub user' })),
    },
};

export const nameOf = (provider: SignInProvider) => SERVICES[provider].name;

export interface OAuthSettings {
    /** The address people use, without a path. */
    publicUrl: string;
    clients: ReadonlyMap<SignInProvider, { id: string; secret: string }>;
}

function readPublicUrl(env: Env) {

    const railway = env.RAILWAY_PUBLIC_DOMAIN?.trim();

    const address = env.PUBLIC_URL?.trim() || (railway && 'https://' + railway);

    if (!address) throw new Error('PUBLIC_URL is missing. Signing in with Google or GitHub needs the address people open, such as https://app.example.com');

    const url = URL.canParse(address) ? new URL(address) : undefined;

    // Anything after the host would be lost on the way back, so it is a mistake.
    if (!url || !/^https?:$/.test(url.protocol) || url.href !== url.origin + '/') throw new Error('PUBLIC_URL must be only a scheme and a host, such as https://app.example.com');

    if (env.NODE_ENV === 'production' && url.protocol !== 'https:') throw new Error('PUBLIC_URL must start with https://');

    return url.origin;
}

/** The services the operator registered this server with; undefined without any. An error names the variable and never its value. */
export function readOAuthSettings(env: Env): OAuthSettings | undefined {

    const clients = new Map<SignInProvider, { id: string; secret: string }>();

    for (const provider of SignInProviderZod.options) {

        const { clientId, clientSecret } = SERVICES[provider];

        const id = env[clientId]?.trim();

        const secret = env[clientSecret]?.trim();

        if (id && secret) clients.set(provider, { id, secret });
        else if (id || secret) throw new Error(`${id ? clientSecret : clientId} is missing, while ${id ? clientId : clientSecret} is set`);
    }

    return clients.size ? { publicUrl: readPublicUrl(env), clients } : undefined;
}

const REQUEST_MS = 10_000;

const TokenZod = z.object({ access_token: z.string().min(1) });

function parse(text: string): unknown {

    try {

        return JSON.parse(text);
    } catch {

        return undefined;
    }
}

/** Talks to the services. `fetch` is there for tests. */
export function createOAuth({ publicUrl, clients }: OAuthSettings, fetch: Fetch = globalThis.fetch) {

    const callbackOf = (provider: SignInProvider) => publicUrl + '/auth/callback/' + provider;

    /** The page of the service where the person agrees. */
    function addressOf({ provider, state, verifier }: Pick<Flow, 'provider' | 'state' | 'verifier'>) {

        const { authorize, scope } = SERVICES[provider];

        const url = new URL(authorize);

        url.search = new URLSearchParams({
            client_id: clients.get(provider)?.id ?? '',
            redirect_uri: callbackOf(provider),
            response_type: 'code',
            ...(scope ? { scope } : {}),
            state,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            code_challenge_method: 'S256',
            // Otherwise the next person at a shared computer lands in the account of the last one.
            prompt: 'select_account',
        }).toString();

        return url.href;
    }

    async function ask(url: string, { headers, ...init }: { method?: string; headers?: Record<string, string>; body?: URLSearchParams }) {

        const response = await fetch(url, {
            ...init,
            headers: { accept: 'application/json', 'user-agent': 'TendonAI', ...headers },
            redirect: 'error',
            signal: timeLimit(REQUEST_MS),
        });

        const text = await response.text();

        return { ok: response.ok, broken: response.status >= 500, body: parse(text) };
    }

    /** Who came back with this answer of the service. */
    async function identify({ provider, verifier }: Flow, answer: URLSearchParams): Promise<Person | { refused: SignInError }> {

        const service = SERVICES[provider];

        const client = clients.get(provider);

        const code = answer.get('code');

        const issuer = answer.get('iss');

        // The log says at which step it ended, so the operator can find a wrong setting, but not what was answered.
        function end(step: string, refused: SignInError) {

            console.error('A sign-in with ' + service.name + ' ended ' + step + '.');

            return { refused };
        }

        if (!client || !code) return { refused: 'refused' };

        // An answer that another service made must not count here.
        if (issuer === null ? service.alwaysNamesIssuer : issuer !== service.issuer) return end('with an answer that does not say it comes from there', 'refused');

        try {

            const token = await ask(service.token, {
                method: 'POST',
                body: new URLSearchParams({
                    grant_type: 'authorization_code',
                    code,
                    client_id: client.id,
                    client_secret: client.secret,
                    redirect_uri: callbackOf(provider),
                    code_verifier: verifier,
                }),
            });

            // GitHub reports a refusal with status 200, so only the token itself counts.
            const granted = TokenZod.safeParse(token.body);

            if (!granted.success)
                return end(
                    `when its code was exchanged. If this repeats, check ${service.clientId}, ${service.clientSecret} and the callback address`,
                    token.broken ? 'unreachable' : 'refused',
                );

            const user = await ask(service.user, { headers: { authorization: 'Bearer ' + granted.data.access_token } });

            const person = service.person.safeParse(user.body);

            if (!user.ok || !person.success) return end('when it was asked who signed in', user.broken ? 'unreachable' : 'refused');

            return { provider, ...person.data };
        } catch {

            return end('without an answer', 'unreachable');
        }
    }

    return { publicUrl, providers: [...clients.keys()], addressOf, identify };
}

const FLOW_COOKIE = 'tendon_oauth';

const FLOW_SECONDS = 10 * 60;

const PURPOSE = 'oauth';

const FlowZod = z.object({
    provider: SignInProviderZod,
    /** Comes back from the service and proves that the answer belongs to this browser. Starts with the time it ends. */
    state: z.string(),
    /** PKCE: only whoever started can use the code. */
    verifier: z.string(),
    back: z.string(),
    /** The account that has to come back. Set when somebody only proves again who they are. */
    account: z.string().optional(),
});

export type Flow = z.infer<typeof FlowZod>;

const ended = (state: string) => Number(state.split('.')[0]) < Date.now();

/** An address of the page this server serves, never of another site. */
export function pageAddress(back: string | undefined, add: Record<string, string> = {}) {

    const { searchParams } = new URL(back && /^\/\?[^\\\p{Cc}]*$/u.test(back) ? back : '/', 'http://localhost');

    // What an earlier try left there.
    for (const name of ['sign-in', 'with']) searchParams.delete(name);

    for (const [name, value] of Object.entries(add)) searchParams.set(name, value);

    return '/' + (searchParams.size ? '?' + searchParams.toString() : '');
}

/** Sign-ins on their way through a service. The browser keeps each one in a signed cookie, so starting many of them takes no memory here. */
export function createFlows({ seal, open }: Signer, { secure }: { secure: boolean }) {

    const used = new Map<string, number>();

    function cookie(value: string, maxAge: number) {

        // Lax, because the way back starts at another site, which a strict cookie would not survive.
        return `${FLOW_COOKIE}=${value}; Path=/auth/callback; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    }

    return {
        begin({ provider, back, account }: { provider: SignInProvider; back?: string; account?: string }) {

            const flow: Flow = {
                provider,
                state: Date.now() + FLOW_SECONDS * 1000 + '.' + randomBytes(24).toString('base64url'),
                verifier: randomBytes(32).toString('base64url'),
                back: pageAddress(back),
                ...(account ? { account } : {}),
            };

            return { flow, cookie: cookie(seal(flow, PURPOSE), FLOW_SECONDS) };
        },
        /** The start that this answer belongs to. It works once; a wrong answer does not spend it. */
        redeem(request: Request, provider: SignInProvider, state: string): Flow | { refused: SignInError } {

            const value = readCookie(request, FLOW_COOKIE);

            // A browser drops the cookie when its time is over, which is not the same as refusing cookies.
            if (!value) return { refused: ended(state) ? 'expired' : 'cookie' };

            const flow = FlowZod.safeParse(open(value, PURPOSE)?.content).data;

            if (!flow || flow.provider !== provider || flow.state !== state || ended(state) || used.has(state)) return { refused: 'expired' };

            for (const [old, until] of used) if (until < Date.now()) used.delete(old);

            used.set(state, Date.now() + FLOW_SECONDS * 1000);

            return flow;
        },
        /** Removes the cookie of a spent start. */
        end: () => cookie('', 0),
    };
}
