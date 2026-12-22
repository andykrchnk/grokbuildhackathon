import { z } from 'zod';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';

import { ChatError } from './agent.ts';

const AuthBlockerZod = z.object({
    code: z.enum(['provider_disabled', 'cli_missing', 'not_signed_in']),
    title: z.string(),
    detail: z.string(),
    steps: z.array(z.string()).min(1),
    docsUrl: z.url({ protocol: /^https$/ }).optional(),
});

const AuthStatusZod = z.object({
    mode: z.enum(['oauth', 'apiKey', 'disabled']),
    signedIn: z.boolean(),
    providerEnabled: z.boolean(),
    cliInstalled: z.boolean(),
    ready: z.boolean(),
    blocker: AuthBlockerZod.optional(),
});

export type AuthStatus = z.infer<typeof AuthStatusZod>;
export type AuthBlocker = z.infer<typeof AuthBlockerZod>;

async function get(path: string) {

    const response = await apiFetch('/trpc/' + path, { signal: AbortSignal.timeout(15000) });

    if (!response.ok) throw new ChatError('Could not reach the design agent. Check the server and try again.');

    return z.object({ result: z.object({ data: z.unknown() }) }).parse(await response.json()).result.data;
}

async function post(path: string) {

    const response = await apiFetch('/trpc/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(30000),
    });

    if (response.status === 501) throw new ChatError('Grok OAuth login is unavailable. Start the server with GROK_LOGIN_HOME.');

    const body: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {

        const message =
            body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object' && 'message' in body.error && typeof body.error.message === 'string'
                ? body.error.message
                : 'Could not start Grok sign-in. Check the server and try again.';

        throw new ChatError(message);
    }

    return z.object({ result: z.object({ data: z.unknown() }) }).parse(body).result.data;
}

export async function fetchAuthStatus() {

    return AuthStatusZod.parse(await get('agent.authStatus'));
}

export async function startGrokLogin() {

    return z.object({ url: z.url({ protocol: /^https$/ }) }).parse(await post('agent.login'));
}
