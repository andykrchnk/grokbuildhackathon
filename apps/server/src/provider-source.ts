import { TRPCError } from '@trpc/server';

import { AgentError, type AgentProvider } from '@repo/agent';
import type { ProviderId } from '@repo/types';

import { NOT_CONNECTED, sentence } from './connection-problems.ts';

/**
 * Finds the provider in use of the user who asks; undefined while they have none. With `id` it finds that one of all
 * they have connected, which can be the one in use too, and then it is the same object.
 */
export type ProviderSource = (user?: string, id?: ProviderId) => Promise<AgentProvider | undefined>;

/** One provider for everybody is a source too. */
export function toSource(provider: AgentProvider | ProviderSource): ProviderSource {

    // It has no ID to ask for, so agents of a team run on it like the lead.
    return typeof provider === 'function' ? provider : async (_user, id) => (id ? undefined : provider);
}

/** The provider of a user whose request cannot go on without one. */
export async function requireProvider(source: ProviderSource, user?: string): Promise<AgentProvider> {

    const provider = await source(user);

    if (!provider) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: sentence(NOT_CONNECTED) });

    return provider;
}

/** The refusal that tells the user why their provider failed, when it said so. Errors with a code are written for them. */
export function providerFailure(error: unknown) {

    return error instanceof AgentError && error.code ? new TRPCError({ code: 'PRECONDITION_FAILED', message: error.message, cause: error }) : undefined;
}
