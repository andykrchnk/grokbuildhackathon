import { statfs } from 'node:fs/promises';

import { TRPCError } from '@trpc/server';

import { eraseRemoved } from './design-erase.ts';
import { $$designs } from './designs.ts';
import { MAX_DESIGNS, MAX_STORED_BYTES, minFreeBytes } from './limits.ts';
import { isMissing, sizeOfExperiment, type Storage } from './locate.ts';

import type { Db } from 'mongodb';
import type { Workspace } from './access.ts';

// Whether an account may store more. This is a demo and everybody shares one volume, so each account
// gets one small project. The team has no such limits.

const MEGABYTE = 1024 * 1024;

const refuse = (message: string) => new TRPCError({ code: 'TOO_MANY_REQUESTS', message });

export interface Space {
    /** Bytes that are still free. */
    free: number;
    /** Bytes of the whole volume. */
    total: number;
}

/** What the volume with this folder has room for. */
export async function spaceOf(root: string): Promise<Space> {

    try {

        const { bavail, blocks, bsize } = await statfs(root);

        return { free: bavail * bsize, total: blocks * bsize };
    } catch (error) {

        // The folder is made with the first design.
        if (isMissing(error)) return { free: Infinity, total: Infinity };
        throw error;
    }
}

export const isAlmostFull = ({ free, total }: Space) => free < minFreeBytes(total);

export interface RoomOptions {
    space?: (root: string) => Promise<Space>;
    maxBytes?: number;
}

interface Target {
    db: Db;
    workspace: Workspace;
}

export type Room = ReturnType<typeof createRoom>;

export function createRoom(storage: Storage, { space = spaceOf, maxBytes = MAX_STORED_BYTES }: RoomOptions = {}) {

    /** Everything an account has stored, removed designs too. */
    async function bytesOf({ db, workspace }: Target) {

        let bytes = 0;

        for (const { experimentId } of await $$designs.allOf({ db, workspace })) if (experimentId) bytes += await sizeOfExperiment(storage, experimentId);

        return bytes;
    }

    /** Erases what an account has removed. Returns how many designs that were. */
    const makeRoom = ({ db, workspace }: Target) => eraseRemoved({ ...storage, db }, { time: new Date(), workspace });

    /** What the owner of a full project reads, or undefined while there is room. */
    async function whyFull(target: Target) {

        if (target.workspace === 'team' || (await bytesOf(target)) < maxBytes) return undefined;

        return `Your project has reached the ${Math.round(maxBytes / MEGABYTE)} MB this demo allows. You can still look at it and download it. To go on, delete it and start a new one.`;
    }

    async function assertSpace(target: Target) {

        if (isAlmostFull(await space(storage.store.root)))
            throw refuse('This server has almost no disk space left, so nothing new can start right now. Your projects are safe. Try again later.');

        if (!(await whyFull(target))) return;

        // What was removed takes room as well, so it goes now and not only after a day.
        await makeRoom(target);

        const reason = await whyFull(target);

        if (reason) throw refuse(reason);
    }

    /** Refuses a new run when there is no room for what it would store. */
    async function assertForRun(target: Target) {

        if (target.workspace !== 'team') await assertSpace(target);
    }

    /** Refuses one more design, a new one or one that comes back. */
    async function assertForDesign(target: Target, { comesBack = false }: { comesBack?: boolean } = {}) {

        if (target.workspace === 'team') return;

        if ((await $$designs.count(target)) >= MAX_DESIGNS) throw refuse('This demo has room for one project per person. Delete yours to start a new one.');

        // What comes back was counted all the time, and making room would erase it.
        if (comesBack) return;

        // Whoever starts over has given up what they deleted. This also keeps empty projects from piling up.
        await makeRoom(target);
        await assertSpace(target);
    }

    return { assertForRun, assertForDesign, whyFull };
}
