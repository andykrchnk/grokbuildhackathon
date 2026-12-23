import { $$designs, type DesignParts } from './designs.ts';
import { eraseExperiment, type Storage } from './locate.ts';
import { $$messages } from './messages.ts';

import type { Db } from 'mongodb';
import type { Workspace } from './access.ts';

// Erases designs for good. The document of a design always goes last: without it nobody would find what is
// left of a design, and its experiment would count as the team's.

export interface EraseFrom extends Storage {
    db: Db;
}

/** Erases the experiment of a design and then its chat. Can be repeated. */
export async function eraseContent({ db, ...storage }: EraseFrom, { id, experimentId }: DesignParts) {

    if (experimentId) await eraseExperiment(storage, experimentId);

    await $$messages.eraseOf({ db, designId: id });
}

/**
 * Erases the designs that accounts, or one of them, had removed by `time`. What fails stays removed for the
 * next try. The team's are never erased. Returns how many are gone.
 */
export async function eraseRemoved(from: EraseFrom, { time, workspace }: { time: Date; workspace?: Workspace }) {

    let erased = 0;

    for (const design of await $$designs.removedBy({ db: from.db, time, workspace })) {

        try {

            if (!(await $$designs.giveUp({ db: from.db, designId: design.id }))) continue;

            await eraseContent(from, design);
            await $$designs.eraseOne({ db: from.db, designId: design.id });
            erased++;
        } catch (error) {

            console.error('Could not erase a removed design', error instanceof Error ? error.name : 'unknown error');
        }
    }

    return erased;
}
