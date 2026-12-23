import { statfs } from 'node:fs/promises';

import { TRPCError } from '@trpc/server';

import { eraseRemoved, type EraseFrom } from './design-erase.ts';
import { $$designs } from './designs.ts';
import { MAX_DESIGNS, MAX_STORED_BYTES, MIN_FREE_BYTES } from './limits.ts';
import { isMissing, sizeOfExperiment, type Storage } from './locate.ts';

import type { Db } from 'mongodb';
import type { Workspace } from './access.ts';

// Whether an account may store more. Everybody shares one volume, so nobody can be allowed to fill it.
// The team has no such limits.

const refuse = (message: string) => new TRPCError({ code: 'TOO_MANY_REQUESTS', message });

async function freeBytesOf(root: string) {

    try {

        const { bavail, bsize } = await statfs(root);

        return bavail * bsize;
    } catch (error) {

        // The folder is made with the first design.
        if (isMissing(error)) return Infinity;
        throw error;
    }
}

export interface RoomOptions {
    freeBytes?: (root: string) => Promise<number>;
    maxDesigns?: number;
    maxBytes?: number;
}

interface Target {
    db: Db;
    workspace: Workspace;
}

export type Room = ReturnType<typeof createRoom>;

export function createRoom(storage: Storage, { freeBytes = freeBytesOf, maxDesigns = MAX_DESIGNS, maxBytes = MAX_STORED_BYTES }: RoomOptions = {}) {

    /** Everything an account has stored, removed designs too. */
    async function bytesOf({ db, workspace }: Target) {

        let bytes = 0;

        for (const { experimentId } of await $$designs.allOf({ db, workspace })) if (experimentId) bytes += await sizeOfExperiment(storage, experimentId);

        return bytes;
    }

    async function assertSpace(target: Target) {

        if ((await freeBytes(storage.store.root)) < MIN_FREE_BYTES)
            throw refuse('This server has almost no disk space left, so nothing new can start right now. Your projects are safe. Try again later.');

        if ((await bytesOf(target)) < maxBytes) return;

        // What was removed takes room as well, so it goes now and not only in some days.
        const from: EraseFrom = { ...storage, db: target.db };

        if ((await eraseRemoved(from, { time: new Date(), workspace: target.workspace })) && (await bytesOf(target)) < maxBytes) return;

        throw refuse(`Your projects take up all of the ${Math.round(maxBytes / 1024 / 1024)} MB you can use here. Delete a project you no longer need, then try again.`);
    }

    /** Refuses a new run when there is no room for what it would store. */
    async function assertForRun(target: Target) {

        if (target.workspace !== 'team') await assertSpace(target);
    }

    /** Refuses one more design, a new one or one that comes back. */
    async function assertForDesign(target: Target) {

        if (target.workspace === 'team') return;

        if ((await $$designs.count(target)) >= maxDesigns)
            throw refuse(`You have ${maxDesigns} projects, which is the most you can have here. Delete one you no longer need, then try again.`);

        await assertSpace(target);
    }

    return { assertForRun, assertForDesign };
}
