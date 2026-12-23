import type { ExperimentStore, Workspace } from '@repo/harness';
import { $$experiment } from '@repo/harness';

import type { Snapshots } from './snapshots.ts';

// Experiments live in the store of this server. With shared storage the newest files may be a
// copy restored from the database instead, so everything that reads or changes an experiment asks here.

export interface Storage {
    store: ExperimentStore;
    /** Shared storage; absent when this server keeps its experiments to itself. */
    snapshots?: Snapshots;
}

/** Whether something failed only because there is no such experiment, version or file. */
export function isMissing(error: unknown) {

    return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

/** Where the newest files of an experiment are. */
export async function locate({ store, snapshots }: Storage, experimentId: string): Promise<Workspace> {

    const location = await snapshots?.open(experimentId);

    return { ...store, root: location?.root ?? store.root, experimentId };
}

/** Takes an experiment out of reach, here and in the shared storage, without erasing it. */
export async function withdraw({ store, snapshots }: Storage, experimentId: string) {

    await snapshots?.hide(experimentId);

    try {

        await $$experiment.remove({ ...store, experimentId });
    } catch (error) {

        await snapshots?.show(experimentId);
        throw error;
    }
}

/** Brings a withdrawn experiment back. */
export async function bringBack({ store, snapshots }: Storage, experimentId: string) {

    await $$experiment.restore({ ...store, experimentId });
    await snapshots?.show(experimentId);
}

/** Erases an experiment for good, a removed one too, with every copy here and in the shared storage. Can be repeated. */
export async function eraseExperiment({ store, snapshots }: Storage, experimentId: string) {

    // It waits for a save on its way, which still reads the files.
    await snapshots?.erase(experimentId);
    await $$experiment.erase({ ...store, experimentId });
}

/** How many bytes an experiment takes, a removed one too. */
export async function sizeOfExperiment({ store, snapshots }: Storage, experimentId: string) {

    const [files = 0, stored = 0] = await Promise.all([$$experiment.sizeOf({ ...store, experimentId }), snapshots?.sizeOf(experimentId)]);

    return files + stored;
}
