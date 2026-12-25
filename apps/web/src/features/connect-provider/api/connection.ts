import { z } from 'zod';

import { ConnectionCheckZod, ConnectionStatusZod, SignInZod, type CliId, type ConnectionInput, type ProviderId } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';

/** Why a request about the provider got no useful answer. `unreachable` says nothing about the provider itself. */
export class ConnectionError extends Error {
    readonly unreachable: boolean;

    constructor(message: string, { unreachable = false } = {}) {

        super(message);
        this.name = 'ConnectionError';
        this.unreachable = unreachable;
    }
}

export const UNREACHABLE = 'The server did not answer. Check that it is running, then try again.';

// A refusal carries a tRPC body. Anything else comes from a proxy in front of a server that is down.
const RefusalZod = z.object({ error: z.object({ message: z.string(), data: z.object({ code: z.string() }) }) });

/** Codes whose message the server writes for people. The others may repeat what was sent, so their text is not shown. */
const spoken = new Set(['CONFLICT', 'FORBIDDEN', 'PRECONDITION_FAILED', 'TOO_MANY_REQUESTS']);

function refusal(body: unknown) {

    const parsed = RefusalZod.safeParse(body);

    if (!parsed.success) return new ConnectionError(UNREACHABLE, { unreachable: true });

    const { message, data } = parsed.data.error;

    if (spoken.has(data.code) && message && message.length <= 300) return new ConnectionError(message);

    if (data.code === 'TOO_MANY_REQUESTS') return new ConnectionError('Too many attempts. Wait a minute, then try again.');

    if (data.code === 'BAD_REQUEST') return new ConnectionError('The server did not accept this. Check what you entered.');

    if (data.code === 'UNAUTHORIZED') return new ConnectionError('Your session ended. Sign in again.');

    return new ConnectionError('Something went wrong on the server. Try again.');
}

async function call<T>(path: string, schema: z.ZodType<T>, { input, timeout, post = false }: { input?: unknown; timeout: number; post?: boolean }) {

    const init: RequestInit = post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input ?? {}) } : { cache: 'no-store' };

    const response = await apiFetch('/trpc/connection.' + path, { ...init, signal: AbortSignal.timeout(timeout) }).catch(() => {

        // The cause is left out: it could hold the request, and with it the key.
        throw new ConnectionError(UNREACHABLE, { unreachable: true });
    });

    const body: unknown = await response.json().catch(() => undefined);

    if (!response.ok) throw refusal(body);

    const parsed = z.object({ result: z.object({ data: schema }) }).safeParse(body);

    if (!parsed.success) throw new ConnectionError('The server gave an answer this page does not understand. Reload the page.');

    return parsed.data.result.data;
}

export function fetchConnection() {

    return call('get', ConnectionStatusZod, { timeout: 15_000 });
}

/** Lists the models a key can use. Free, and stores nothing. */
export function checkConnection(input: ConnectionInput) {

    return call('check', ConnectionCheckZod, { input, timeout: 45_000, post: true });
}

/** Tries the provider with one tiny request, then uses it from the next run on, or only for agents of a team. Nothing changes when that fails. */
export function saveConnection(input: ConnectionInput) {

    return call('save', ConnectionCheckZod, { input, timeout: 120_000, post: true });
}

/** Forgets one of the user's own providers with its key and sign-in, the one in use when none is named. */
export function removeConnection(provider?: ProviderId) {

    return call('remove', ConnectionStatusZod, { input: { provider }, timeout: 15_000, post: true });
}

/** Goes back to the provider that the server brings. The one in use before stays connected. */
export function chooseServerProvider() {

    return call('useServer', ConnectionStatusZod, { timeout: 15_000, post: true });
}

/** Starts the sign-in to a command line tool. The status carries its page until it ends. */
export function startSignIn(provider: CliId) {

    return call('signIn', SignInZod, { input: { provider }, timeout: 60_000, post: true });
}

/** Hands in the code that the page of a sign-in ended with. The tool then trades it for the sign-in, which takes some seconds. */
export function finishSignIn(code: string) {

    return call('finishSignIn', ConnectionStatusZod, { input: { code }, timeout: 60_000, post: true });
}

export function cancelSignIn() {

    return call('cancelSignIn', ConnectionStatusZod, { timeout: 15_000, post: true });
}
