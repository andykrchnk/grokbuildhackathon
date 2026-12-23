import { eraseRemoved, type EraseFrom } from './design-erase.ts';
import { CLEAN_UP_EVERY_MS, KEEP_REMOVED_MS } from './limits.ts';

import type { AccountEraser } from './account-erase.ts';
import type { Connections } from './connections.ts';

export interface CleanUpOptions extends EraseFrom {
    connections: Pick<Connections, 'tidy'>;
    /** Absent on a server without accounts. */
    eraser?: Pick<AccountEraser, 'resume'>;
}

/** Clears away what nobody needs any more. Two calls at once share one clean-up. Never rejects. */
export function createCleanUp({ connections, eraser, ...from }: CleanUpOptions) {

    let running: Promise<void> | undefined;

    async function run() {

        await connections.tidy();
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
