import { TRPCError } from '@trpc/server';

import { AgentError, type AgentProvider } from '@repo/agent';

import { NOT_CONNECTED, sentence } from './connection-problems.ts';

/** Finds the provider of the user who asks; undefined while they have none. */
export type ProviderSource = (user?: string) => Promise<AgentProvider | undefined>;

/** One provider for everybody is a source too. */
export function toSource(provider: AgentProvider | ProviderSource): ProviderSource {

    return typeof provider === 'function' ? provider : async () => provider;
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
