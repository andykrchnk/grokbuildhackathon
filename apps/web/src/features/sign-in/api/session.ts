import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';

// `open` means the server runs without a login (local development).
export type Session = { username: string | null; open?: boolean };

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

async function readSession(): Promise<Session | null> {

    const response = await apiFetch('/auth/me');

    if (response.status === 401) return null;

    if (!response.ok) throw new Error('Could not reach the server.');

    return (await response.json()) as Session;
}

/** `null` means signed out. As long as there is no answer at all, `data` stays undefined. */
export const sessionQuery = queryOptions({
    queryKey: SESSION_KEY,
    queryFn: readSession,
    // A session holds until the server refuses a request. Being signed out is checked again
    // when the user comes back to the tab, because they may have signed in in another one.
    staleTime: (query) => (query.state.data === null ? 0 : Infinity),
    // Only a check without an answer fails, and that says nothing about the session.
    retry: true,
    retryDelay: (failures) => Math.min(1000 * 2 ** failures, 5000),
});

/** Stores a new session. A check that is still under way was sent before the sign-in, so its answer is dropped. */
export async function openSession(client: QueryClient, session: Session) {

    await client.cancelQueries({ queryKey: SESSION_KEY });
    client.setQueryData(SESSION_KEY, session);
}

export function useSession() {

    return useQuery(sessionQuery);
}

export function useSignIn() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: (input: { username: string; password: string }) => postAuth<Session>('/auth/login', input),
        onSuccess: (session) => openSession(client, session),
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
        mutationFn: () => postAuth<Session>('/auth/local'),
        onSuccess: (session) => openSession(client, session),
    });
}

export function useSignOut() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async () => {

            if (!(await apiFetch('/auth/logout', { method: 'POST' })).ok) throw new Error('Could not sign out');
        },
        onSuccess: () => {

            // Drop the session first so the gate switches screens, then forget every other cached response.
            client.setQueryData(SESSION_KEY, null);
            client.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
            // A fresh page also drops designs held in memory outside the query cache.
            window.location.replace('/');
        },
    });
}

/** Re-checks the session after any API call is refused, so an expired login shows the sign-in screen. */
export function useSessionExpiry() {

    const client = useQueryClient();

    return () => void client.invalidateQueries({ queryKey: SESSION_KEY });
}
