import { useEffect } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { AccountZod, SignInProviderZod, type Account, type OAuthStartInput, type SignInProvider } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';
import { forgetPersonalSettings } from '../../../shared/lib/personal-settings.ts';
import { noteDeleted } from '../model/arrival.ts';

/** What a signed-out person can use here. */
export interface SignInWays {
    providers: SignInProvider[];
    /** Accounts with a password, and their passkeys. */
    passwords: boolean;
}

/** `last` is who was signed in on this page before, until it is loaded again. */
export type Session =
    /** Without an account the server runs without a sign-in, as on somebody's own computer. */
    | { state: 'in'; account?: Account; last?: string }
    | ({ state: 'out'; last?: string } & SignInWays)
    /** Just signed out; a fresh page is on its way. */
    | { state: 'leaving' };

export const SESSION_KEY = ['session'] as const;

/** Sends JSON to a sign-in route. A refusal becomes an AuthError with the server's own words. */
export async function postAuth<T>(path: string, input: unknown = {}): Promise<T> {

    const response = await apiFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }).catch(() => {

        throw new AuthError('Could not reach the server. Try again in a moment.');
    });

    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };

    if (!response.ok) throw new AuthError(body.error ?? 'Something went wrong. Try again.', body.code);

    return body as T;
}

export class AuthError extends Error {
    /** What the server needs next, when a retry alone will not help. */
    readonly code?: string;

    constructor(message: string, code?: string) {

        super(message);
        this.name = 'AuthError';
        this.code = code;
    }
}

const OpenZod = z.object({ open: z.literal(true) });

/** A server that does not say it may still have accounts with a password. */
const WaysZod = z.object({ providers: z.array(z.string()).catch([]), passwords: z.boolean().catch(true) }).catch({ providers: [], passwords: true });

function lastOf(client: QueryClient) {

    const session = client.getQueryData<Session>(SESSION_KEY);

    if (!session || session.state === 'leaving') return undefined;

    return (session.state === 'in' ? session.account?.username : undefined) ?? session.last;
}

/** Whether the page still holds the projects of somebody else, who was signed in before. */
export function isSomebodyElse(session: Session) {

    return session.state === 'in' && session.last !== undefined && session.last !== session.account?.username;
}

async function readSession(client: QueryClient): Promise<Session> {

    const last = lastOf(client);

    const response = await apiFetch('/auth/me');

    if (response.status === 401) {

        const { providers, passwords } = WaysZod.parse(await response.json().catch(() => undefined));

        // In the order of this page, and without a service it does not know.
        return { state: 'out', providers: SignInProviderZod.options.filter((provider) => providers.includes(provider)), passwords, last };
    }

    if (!response.ok) throw new Error('Could not reach the server.');

    const body: unknown = await response.json();

    return OpenZod.safeParse(body).success ? { state: 'in' } : { state: 'in', account: AccountZod.parse(body), last };
}

/** As long as there is no answer at all, `data` stays undefined. */
export const sessionQuery = queryOptions({
    queryKey: SESSION_KEY,
    queryFn: ({ client }) => readSession(client),
    // A session holds until the server refuses a request. Being signed out is checked again
    // when the user comes back to the tab, because they may have signed in in another one.
    staleTime: (query) => (query.state.data?.state === 'out' ? 0 : Infinity),
    // Only a check without an answer fails, and that says nothing about the session.
    retry: true,
    retryDelay: (failures) => Math.min(1000 * 2 ** failures, 5000),
    gcTime: Infinity,
});

/** Stores a new session. A check that is still under way was sent before the sign-in, so its answer is dropped. */
export async function openSession(client: QueryClient, account: Account) {

    await client.cancelQueries({ queryKey: SESSION_KEY });
    client.setQueryData<Session>(SESSION_KEY, { state: 'in', account, last: lastOf(client) });
}

export function useSession() {

    return useQuery(sessionQuery);
}

/** Who is signed in. Undefined where the server runs without a sign-in. */
export function useAccount() {

    const session = useSession().data;

    return session?.state === 'in' ? session.account : undefined;
}

export function useSignIn() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: (input: { username: string; password: string }) => postAuth<Account>('/auth/login', input),
        onSuccess: (account) => openSession(client, account),
    });
}

/** Whether the local development server offers its one-click sign-in. Never asked on a real host. */
export function useLocalSignInOffer() {

    const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

    return useQuery({ queryKey: ['local-sign-in'], queryFn: async () => (await apiFetch('/auth/local')).ok, enabled: local, staleTime: Infinity, retry: false }).data === true;
}

export function useLocalSignIn() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: () => postAuth<Account>('/auth/local'),
        onSuccess: (account) => openSession(client, account),
    });
}

// The page of the service is long there by then. If it is not, the buttons must work again.
const LEAVING_MS = 15_000;

/** Goes to Google or GitHub. `leaving` names the service until its page replaces this one. */
export function useServiceSignIn() {

    const start = useMutation({
        mutationFn: async (input: OAuthStartInput) => z.object({ url: z.url({ protocol: /^https?$/ }) }).parse(await postAuth('/auth/oauth/start', input)).url,
        onSuccess: (url) => window.location.assign(url),
    });

    const { reset, isSuccess } = start;

    useEffect(() => {

        // Going back from the service may show this page exactly as it was left.
        const restore = (event: PageTransitionEvent) => event.persisted && reset();

        window.addEventListener('pageshow', restore);

        return () => window.removeEventListener('pageshow', restore);
    }, [reset]);

    useEffect(() => {

        if (!isSuccess) return;

        const timer = window.setTimeout(reset, LEAVING_MS);

        return () => window.clearTimeout(timer);
    }, [isSuccess, reset]);

    return {
        start: start.mutate,
        reset,
        leaving: start.isPending || isSuccess ? start.variables?.provider : undefined,
        failure: start.error ? (start.error instanceof AuthError ? start.error.message : 'Something went wrong. Try again.') : undefined,
    };
}

/** Leaves nothing of this person on the page. */
function leave(client: QueryClient, deleted?: string) {

    // Drop the session first so the gate empties the page, then forget every other cached response.
    client.setQueryData<Session>(SESSION_KEY, { state: 'leaving' });
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
    forgetPersonalSettings({ deleted });
    // A fresh page also drops designs held in memory outside the query cache.
    window.location.replace('/');
}

/** Gives a page that holds the work of somebody else to the person who is signed in now. */
export function startOver() {

    forgetPersonalSettings();
    window.location.replace('/');
}

export function useSignOut() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async () => {

            if (!(await apiFetch('/auth/logout', { method: 'POST' })).ok) throw new Error('Could not sign out');
        },
        onSuccess: () => leave(client),
    });
}

/** Deletes the account and everything in it. Fails with the code `sign_in_again` when the sign-in is not recent. */
export function useDeleteAccount() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: ({ word }: Pick<Account, 'username'> & { /** What the person typed to confirm. */ word: string }) => postAuth('/auth/account/delete', { word }),
        onSuccess: (_, { username }) => {

            noteDeleted();
            leave(client, username);
        },
    });
}

/** Re-checks the session after any API call is refused, so an expired login shows the sign-in screen. */
export function useSessionExpiry() {

    const client = useQueryClient();

    return () => void client.invalidateQueries({ queryKey: SESSION_KEY });
}
