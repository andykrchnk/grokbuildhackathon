import type { ConnectionStatus } from '@repo/types';

/**
 * What the app shows for a connection. `choose` replaces everything, but only where one
 * person runs TendonAI on their own computer; on a server the agent panel asks instead.
 * Without an answer the app opens anyway: most of it works without an AI model.
 */
export function gateFor(
    status: ConnectionStatus | undefined,
    { failed, before }: { failed: boolean; /** It was open on the last visit. */ before: boolean },
): 'wait' | 'choose' | 'open' {

    if (status) return status.place === 'computer' && !status.chosen ? 'choose' : 'open';

    return failed || before ? 'open' : 'wait';
}

/** Changes whenever the next run would use something else, so everything read from the old provider can be read again. */
export function connectionIdentity({ provider, source, model, baseUrl, keyEnding }: ConnectionStatus) {

    return JSON.stringify([provider, source, model, baseUrl, keyEnding]);
}

/** How long to wait before asking for the status again, or false to wait for a reason. */
export function pollEvery({ status, failed }: { status?: ConnectionStatus; failed: boolean }) {

    if (status?.signIn) return 1500;

    if (failed) return 5000;

    // A tool that takes its time answers within seconds, and until then nobody can use it.
    if (status?.options.some((option) => option.pending)) return 3000;

    // The cause may go away outside of this page, such as a finished install or a limit that is over.
    if (status && !status.ready) return 10_000;

    return status?.problem ? 60_000 : (false as const);
}
