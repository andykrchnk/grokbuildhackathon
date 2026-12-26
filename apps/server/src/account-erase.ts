import { eraseContent, type EraseFrom } from './design-erase.ts';
import { $$designs } from './designs.ts';
import { $$savedTeams } from './saved-teams.ts';

import type { AccountId, Accounts } from './accounts.ts';
import type { Connections } from './connections.ts';
import type { Places } from './places.ts';
import type { createSessions } from './sessions.ts';

// Deletes an account from Google or GitHub for good, with everything in it. First everything that could
// still write has to end, then what was written goes, and the record of the account goes last. So a
// deletion that was interrupted can always be found and repeated.

export interface AccountEraseOptions extends EraseFrom {
    accounts: Accounts;
    places: Places;
    sessions?: ReturnType<typeof createSessions>;
    connections?: Connections;
}

export type AccountEraser = ReturnType<typeof createAccountEraser>;

export function createAccountEraser({ accounts, places, sessions, connections, ...from }: AccountEraseOptions) {

    const { db } = from;

    const erasing = new Map<string, Promise<void>>();

    async function run(account: AccountId) {

        await accounts.beginDeletion(account);
        await places.close(account);
        await sessions?.stopOf(account);
        await connections?.forgetUser(account);
        await $$savedTeams.erase({ db, user: account });

        for (const design of await $$designs.allOf({ db, workspace: account })) await eraseContent(from, design);

        await $$designs.erase({ db, workspace: account });
        await accounts.finishDeletion(account);
    }

    /** Resolves when nothing is left of the account. When it fails, the account stays closed and the deletion can be repeated. */
    function erase(id: string) {

        if (!id.startsWith('acct:')) throw new Error('Only an account from Google or GitHub can be deleted');

        const running = erasing.get(id) ?? run(id as AccountId).finally(() => erasing.delete(id));

        erasing.set(id, running);

        return running;
    }

    /** Goes on with deletions that were interrupted. Never rejects. */
    async function resume() {

        for (const id of accounts.unfinished()) {

            await erase(id).then(
                () => console.log('Finished deleting an account.'),
                (error: unknown) => console.error('Could not delete an account completely (' + (error instanceof Error ? error.name : 'unknown error') + ').'),
            );
        }
    }

    return { erase, resume };
}
