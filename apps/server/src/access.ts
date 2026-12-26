import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { $$experiment } from '@repo/harness';
import { IdentifierZod } from '@repo/types';

import { $$designs, requireDb } from './designs.ts';
import { isMissing, locate, type Storage } from './locate.ts';

import type { Db } from 'mongodb';

// The one place that decides whose data a request may reach. Every design carries its workspace, and an
// experiment belongs to the workspace of its design.

/** The workspace the team shares, also where nobody signs in, or the private one of an account. */
export type Workspace = 'team' | `acct:${string}`;

/** Who sent a request. Both parts belong together, so nobody can be known without a workspace. */
export interface Identity {
    user: string;
    workspace: Workspace;
}

/** What belongs to a person is filed under this while nobody signs in. No user name can look like it. */
export const EVERYBODY = '*';

export interface Caller extends Storage {
    db?: Db;
    workspace: Workspace;
}

const TargetZod = z.object({ designId: IdentifierZod.optional(), experimentId: IdentifierZod.optional() });

const refuse = (message: string) => new TRPCError({ code: 'NOT_FOUND', message });

/** Whether there are files of an experiment that no design knows. They come from a script of the operator. */
async function hasFiles(caller: Caller, experimentId: string) {

    try {

        await $$experiment.get(await locate(caller, experimentId));

        return true;
    } catch (error) {

        if (isMissing(error)) return false;
        throw error;
    }
}

async function reachesExperiment(caller: Caller, experimentId: string) {

    const design = caller.db && (await $$designs.ownerOf({ db: caller.db, experimentId }));

    if (design) return (design.workspace ?? 'team') === caller.workspace;

    // Only what really exists is the team's. Otherwise the team could tell a foreign experiment from an unknown one.
    return caller.workspace === 'team' && hasFiles(caller, experimentId);
}

/** Refuses a design or an experiment of another workspace in the words used for one that does not exist. True when the request named one. */
export async function assertReach(caller: Caller, input: unknown) {

    const target = TargetZod.safeParse(input ?? {});

    if (!target.success) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Expected plain IDs' });

    const { designId, experimentId } = target.data;

    if (designId) {

        const design = await $$designs.ownerOf({ db: requireDb(caller), designId });

        if (!design || (design.workspace ?? 'team') !== caller.workspace) throw refuse('Design not found');
    }

    if (experimentId && !(await reachesExperiment(caller, experimentId))) throw refuse('Experiment or snapshot not found');

    return Boolean(designId || experimentId);
}
