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
