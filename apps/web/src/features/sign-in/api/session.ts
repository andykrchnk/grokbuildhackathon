import { useEffect } from 'react';
import { mutationOptions, queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { AccountZod, SignInProviderZod, type Account, type DeleteAccountInput, type OAuthStartInput, type SignInProvider } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch, onUnauthorized } from '../../../shared/api/http.ts';
import { forgetPersonalSettings, noteOwner, ownerKey, readOwner } from '../../../shared/lib/personal-settings.ts';
import { noteDeleted, type Deleted } from '../model/arrival.ts';

/** What a signed-out person can use here. */
export interface SignInWays {
    providers: SignInProvider[];
    /** Accounts with a password, and their passkeys. */
    passwords: boolean;
}

interface SignedIn {
    state: 'in';
    /** Without one the server runs without a sign-in, as on somebody's own computer. */
    account?: Account;
    last?: string;
    /** The account is being deleted. The server ends its session first, so being refused says nothing yet. */
    deleting?: boolean;
}

/** `last` is who was signed in on this page before. On a fresh page it is whoever left their settings in this browser. */
export type Session =
    | SignedIn
    | ({ state: 'out'; last?: string } & SignInWays)
    /** Just signed out; a fresh page is on its way. */
    | { state: 'leaving' };

export const SESSION_KEY = ['session'] as const;

/** Sends JSON to a sign-in route. A refusal becomes an AuthError with the server's own words. */
export async function postAuth<T>(path: string, input: unknown = {}): Promise<T> {

    const response = await apiFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }).catch(() => {

        throw new AuthError('Could not reach the server. Try again in a moment.', { unanswered: true });
    });

    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };

    if (!response.ok) throw new AuthError(body.error ?? 'Something went wrong. Try again.', { code: body.code, unanswered: body.error === undefined });

    return body as T;
}

export class AuthError extends Error {
    /** What the server needs next, when a retry alone will not help. */
    readonly code?: string;
    /** Nobody knows whether the server did what it was asked. A proxy in front of it answers without a sentence. */
    readonly unanswered: boolean;

    constructor(message: string, { code, unanswered = false }: { code?: string; unanswered?: boolean } = {}) {

        super(message);
        this.name = 'AuthError';
        this.code = code;
        this.unanswered = unanswered;
    }
}

const OpenZod = z.object({ open: z.literal(true) });

/** A server that does not say it may still have accounts with a password. */
const WaysZod = z.object({ providers: z.array(z.string()).catch([]), passwords: z.boolean().catch(true) }).catch({ providers: [], passwords: true });

function lastOf(client: QueryClient) {

    const session = client.getQueryData<Session>(SESSION_KEY);

    if (!session) return readOwner();

    if (session.state === 'leaving') return undefined;

    return (session.state === 'in' ? session.account?.username : undefined) ?? session.last;
}

/** Whether the page still holds projects or settings of somebody else, who was signed in before. */
export function isSomebodyElse(session: Session) {

    return session.state === 'in' && session.last !== undefined && session.last !== session.account?.username;
}

/** The session of an account. Its owner is noted for other tabs and the next visit, but not before the things of somebody else are gone. */
function sessionOf(account: Account, last: string | undefined): Session {

    if (last === undefined || last === account.username) noteOwner(account.username);

    return { state: 'in', account, last };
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

    return OpenZod.safeParse(body).success ? { state: 'in' } : sessionOf(AccountZod.parse(body), last);
}

// Other tabs note who signed in, and this is only for what they could not note.
const RECHECK_MS = 60_000;

/** Whether somebody else may be signed in by now. Then every request of this page counts as theirs. */
function isDoubtful(session: Session | undefined, checkedAt = Date.now()) {

    if (session?.state === 'out') return true;

    // A page that is leaving must not come back, a deletion tells by itself how it ended, and without accounts nothing changes.
    if (session?.state !== 'in' || session.deleting || !session.account) return false;

    return readOwner() !== session.account.username || Date.now() - checkedAt > RECHECK_MS;
}

/** As long as there is no answer at all, `data` stays undefined. */
export const sessionQuery = queryOptions({
    queryKey: SESSION_KEY,
    queryFn: ({ client }) => readSession(client),
    // A session holds until the server refuses a request. Whoever comes back to the tab may
    // have signed in or out in another one meanwhile.
    staleTime: (query) => (query.state.data?.state === 'out' ? 0 : Infinity),
    refetchOnWindowFocus: ({ state }) => isDoubtful(state.data, state.dataUpdatedAt) && 'always',
    // Only a check without an answer fails, and that says nothing about the session.
    retry: true,
    retryDelay: (failures) => Math.min(1000 * 2 ** failures, 5000),
    gcTime: Infinity,
});

/** Stores a new session. A check that is still under way was sent before the sign-in, so its answer is dropped. */
export async function openSession(client: QueryClient, account: Account) {

    await client.cancelQueries({ queryKey: SESSION_KEY });
    client.setQueryData<Session>(SESSION_KEY, sessionOf(account, lastOf(client)));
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

/** Asks anew who is signed in, unless the page is leaving or waits for a deletion. */
export function recheck(client: QueryClient) {

    const session = client.getQueryData<Session>(SESSION_KEY);

    if (session?.state === 'leaving' || (session?.state === 'in' && session.deleting)) return;

    void client.invalidateQueries({ queryKey: SESSION_KEY });
}

/** Asks anew when another tab signs somebody in or out, because two windows side by side are never hidden. Returns a function that ends it. */
export function watchOtherTabs(client: QueryClient) {

    const check = ({ key }: StorageEvent) => {

        if (key === ownerKey && isDoubtful(client.getQueryData(SESSION_KEY))) recheck(client);
    };

    window.addEventListener('storage', check);

    return () => window.removeEventListener('storage', check);
}

/** Leaves nothing of this person on the page. */
function leave(client: QueryClient, deleted?: string) {

    // Drop the session first so the gate empties the page, then forget every other cached response.
    client.setQueryData<Session>(SESSION_KEY, { state: 'leaving' });
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
    forgetPersonalSettings({ deleted });
    // A fresh page also drops designs held in memory outside the query cache. The start page would be the landing page,
    // which cannot say that an account was deleted.
    window.location.replace('/sign-in');
}

/** Gives a page that holds the work of somebody else to the person who is signed in now. */
export function startOver(username: string | undefined) {

    // In another tab they may have started over already, and then the settings are their own.
    if (readOwner() !== username) forgetPersonalSettings();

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

/** Deletes the account and everything in it. Fails with the code `sign_in_again` when the sign-in is not recent. `check` asks who is signed in. */
export function deletion(client: QueryClient, check = sessionQuery) {

    function note(deleting: boolean) {

        client.setQueryData<Session>(SESSION_KEY, (session) => (session?.state === 'in' ? { ...session, deleting } : session));
    }

    function end(deleted: Deleted, username: string) {

        noteDeleted(deleted);
        leave(client, username);
    }

    return mutationOptions({
        mutationFn: (input: DeleteAccountInput) => postAuth('/auth/account/delete', input),
        onMutate: async () => {

            await client.cancelQueries({ queryKey: SESSION_KEY });
            note(true);
        },
        onSuccess: (_, { username }) => end('deleted', username),
        onError: (error, { username }) => {

            const { code, unanswered } = error instanceof AuthError ? error : {};

            if (code === 'closed') return end('closed', username);

            note(false);

            // The person is still signed in and goes on in the dialog.
            if (code === 'sign_in_again') return;

            // Another account may be signed in, or none. This waits for no answer, so the person can read what went wrong.
            void client.fetchQuery({ ...check, staleTime: 0 }).then(({ state }) => {

                // A deletion ends the session first, also when its own answer gets lost.
                if (unanswered && state === 'out') end('closed', username);
            });
        },
    });
}

export function useDeleteAccount() {

    const client = useQueryClient();

    const { fetchStatus } = useSession();

    const remove = useMutation(deletion(client));

    return {
        ...remove,
        /** The answer got lost, and the page is finding out whether the account is still there. */
        isUnsure: remove.error instanceof AuthError && remove.error.unanswered && fetchStatus !== 'idle',
    };
}

/** Keeps the session of the page true: after any API call is refused, and after a sign-in or a sign-out in another tab. */
export function useSessionChecks() {

    const client = useQueryClient();

    useEffect(() => onUnauthorized(() => recheck(client)), [client]);
    useEffect(() => watchOtherTabs(client), [client]);
}
