import { eraseRemoved, type EraseFrom } from './design-erase.ts';
import { CLEAN_UP_EVERY_MS, KEEP_REMOVED_MS } from './limits.ts';
import { readOAuthSettings } from './oauth.ts';

import type { AccountEraser } from './account-erase.ts';
import type { Connections } from './connections.ts';

/**
 * Whether the accounts in the database are this server's own, so that it may erase what they leave. A developer's
 * server can be connected to the database of another one. It would erase the records there but not the files, which
 * lie on the other computer, and without the records nothing finds them again.
 */
export function ownsAccounts(env: Readonly<Record<string, string | undefined>>) {

    return env.NODE_ENV === 'production' || readOAuthSettings(env) !== undefined;
}

export interface CleanUpOptions extends EraseFrom {
    connections: Pick<Connections, 'tidy'>;
    /** False leaves accounts and projects alone, see `ownsAccounts`. */
    mayErase?: boolean;
    /** Absent on a server without accounts. */
    eraser?: Pick<AccountEraser, 'resume'>;
}

/** Clears away what nobody needs any more. Two calls at once share one clean-up. Never rejects. */
export function createCleanUp({ connections, mayErase = true, eraser, ...from }: CleanUpOptions) {

    let running: Promise<void> | undefined;

    async function run() {

        await connections.tidy();

        if (!mayErase) return;

        await eraser?.resume();

        const erased = await eraseRemoved(from, { time: new Date(Date.now() - KEEP_REMOVED_MS) });

        if (erased) console.log('Erased ' + erased + ' projects that were removed long ago.');
    }

    return () =>
        (running ??= run()
            .catch((error: unknown) => console.error('Could not clean up', error instanceof Error ? error.name : 'unknown error'))
            .finally(() => (running = undefined)));
}

/** Cleans up now and every few hours. */
export function keepClean(cleanUp: () => Promise<void>) {

    void cleanUp();
    setInterval(() => void cleanUp(), CLEAN_UP_EVERY_MS).unref();
}
