import { TRPCError } from '@trpc/server';

import { DESIGN_NAME_MAX, DesignRecordZod, UNNAMED_DESIGN, type DesignRecord } from '@repo/types';

import { bringBack, withdraw, type Storage } from './locate.ts';

import type { Workspace } from './access.ts';
import type { Collection, Db } from 'mongodb';

// Named designs (projects). Each lies in a workspace: the one the team shares or the private one of an account.

export interface DesignDocument {
    id: string;
    name: string;
    /** Set while the name is only a placeholder. */
    unnamed?: true;
    experimentId?: string;
    /** The account it belongs to; absent for the designs the team shares. */
    workspace?: string;
    /** Last message sequence number handed out; incremented atomically. */
    messageSeq: number;
    createdAt: Date;
    updatedAt: Date;
    /** Set while the design is removed; everything it had stays stored until it is restored. */
    deletedAt?: Date;
    /** Since when a removed design is being erased. From then on nobody can bring it back. */
    erasingAt?: Date;
}

export const DESIGNS_COLLECTION = 'app-designs';

export function requireDb({ db }: { db?: Db }): Db {

    if (!db) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Design storage is not configured. Set the database connection and restart the server.' });

    return db;
}

const PRESENT = { deletedAt: { $exists: false } };

const RESTORABLE = { deletedAt: { $exists: true }, erasingAt: { $exists: false } };

const within = (workspace: Workspace) => ({ workspace: workspace === 'team' ? { $exists: false } : workspace });

const indexed = new WeakMap<Db, Promise<Collection<DesignDocument>>>();

function collection({ db }: { db: Db }) {

    let ready = indexed.get(db);

    if (!ready) {

        const designs = db.collection<DesignDocument>(DESIGNS_COLLECTION);

        ready = Promise.all([
            designs.createIndex({ id: 1 }, { unique: true }),
            designs.createIndex({ workspace: 1, updatedAt: -1, id: 1 }),
            // One design per experiment.
            designs.createIndex({ experimentId: 1 }, { unique: true, partialFilterExpression: { experimentId: { $exists: true } } }),
        ]).then(() => designs);
        indexed.set(db, ready);
        ready.catch(() => indexed.delete(db));
    }

    return ready;
}

function notFound(): never {

    throw new TRPCError({ code: 'NOT_FOUND', message: 'Design not found' });
}

function toRecord(document: DesignDocument): DesignRecord {

    return DesignRecordZod.parse({
        id: document.id,
        name: document.name,
        ...(document.unnamed ? { unnamed: true } : {}),
        ...(document.experimentId ? { experimentId: document.experimentId } : {}),
        createdAt: document.createdAt.toISOString(),
        updatedAt: document.updatedAt.toISOString(),
    });
}

async function create({ db, workspace, name }: { db: Db; workspace: Workspace; name?: string }): Promise<DesignRecord> {

    const now = new Date();

    const document: DesignDocument = {
        id: crypto.randomUUID(),
        ...(name ? { name } : { name: UNNAMED_DESIGN, unnamed: true }),
        ...(workspace === 'team' ? {} : { workspace }),
        messageSeq: 0,
        createdAt: now,
        updatedAt: now,
    };

    await (await collection({ db })).insertOne({ ...document });

    return toRecord(document);
}

/** Whose design it is, removed or not; null when there is none. */
async function ownerOf({ db, ...by }: { db: Db } & ({ designId: string } | { experimentId: string })) {

    return (await collection({ db })).findOne('designId' in by ? { id: by.designId } : { experimentId: by.experimentId }, { projection: { workspace: 1 } });
}

/** The designs of a workspace, most recently updated first. */
async function list({ db, workspace }: { db: Db; workspace: Workspace }): Promise<DesignRecord[]> {

    const documents = await (
        await collection({ db })
    )
        .find({ ...within(workspace), ...PRESENT })
        .sort({ updatedAt: -1, id: 1 })
        .toArray();

    return documents.map(toRecord);
}

async function get({ db, designId }: { db: Db; designId: string }): Promise<DesignRecord> {

    const document = await (await collection({ db })).findOne({ id: designId, ...PRESENT });

    return document ? toRecord(document) : notFound();
}

/** Gives a design the name a person chose. Its place in the list stays: only work on the design moves it up. */
async function rename({ db, designId, name }: { db: Db; designId: string; name: string }): Promise<DesignRecord> {

    const document = await (await collection({ db })).findOneAndUpdate({ id: designId, ...PRESENT }, { $set: { name }, $unset: { unnamed: '' } }, { returnDocument: 'after' });

    return document ? toRecord(document) : notFound();
}

/**
 * Takes a design away together with its chat and its experiment files. Nothing is erased, so
 * `restore` brings all of it back. `assertIdle` throws while the design runs. It is asked again
 * once the design is marked: a prompt registers its run before it looks for the mark, so when
 * both come at the same moment at least one of them is refused.
 */
async function remove({ db, storage, designId, assertIdle }: { db: Db; storage: Storage; designId: string; assertIdle: (design: DesignRecord) => void }) {

    assertIdle(await get({ db, designId }));

    const designs = await collection({ db });

    const document = await designs.findOneAndUpdate({ id: designId, ...PRESENT }, { $set: { deletedAt: new Date() } }, { returnDocument: 'after' });

    if (!document) return notFound();

    try {

        assertIdle(toRecord(document));

        if (document.experimentId) await withdraw(storage, document.experimentId);
    } catch (error) {

        await designs.updateOne({ id: designId }, { $unset: { deletedAt: '' } });
        throw error;
    }
}

/** Brings back a removed design with its chat and its experiment files. */
async function restore({ db, storage, designId }: { db: Db; storage: Storage; designId: string }): Promise<DesignRecord> {

    const designs = await collection({ db });

    const removed = await designs.findOne({ id: designId, ...RESTORABLE });

    if (!removed) return notFound();

    // Files first: when they cannot be moved the design stays removed and this can be tried again.
    if (removed.experimentId) await bringBack(storage, removed.experimentId);

    const document = await designs.findOneAndUpdate({ id: designId, ...RESTORABLE }, { $unset: { deletedAt: '' } }, { returnDocument: 'after' });

    return document ? toRecord(document) : notFound();
}

/** Names a design that has no name yet; a name the user chose is never replaced. */
async function nameUnnamed({ db, designId, name }: { db: Db; designId: string; name: string }) {

    await (
        await collection({ db })
    ).updateOne({ id: designId, unnamed: true }, { $set: { name: name.slice(0, DESIGN_NAME_MAX).trim().toWellFormed(), updatedAt: new Date() }, $unset: { unnamed: '' } });
}

/** Links an experiment ID only when the design has none yet; false when another link won. */
async function reserveExperiment({ db, designId, experimentId }: { db: Db; designId: string; experimentId: string }) {

    const result = await (await collection({ db })).updateOne({ id: designId, experimentId: { $exists: false } }, { $set: { experimentId, updatedAt: new Date() } });

    return result.modifiedCount === 1;
}

/** Undoes a reservation whose experiment could not be created. */
async function releaseExperiment({ db, designId, experimentId }: { db: Db; designId: string; experimentId: string }) {

    await (await collection({ db })).updateOne({ id: designId, experimentId }, { $unset: { experimentId: '' } });
}

/** Hands out the next message sequence number for a design and marks it updated. */
async function nextSeq({ db, designId }: { db: Db; designId: string }): Promise<number> {

    const document = await (
        await collection({ db })
    ).findOneAndUpdate({ id: designId, ...PRESENT }, { $inc: { messageSeq: 1 }, $set: { updatedAt: new Date() } }, { returnDocument: 'after' });

    return document ? document.messageSeq : notFound();
}

/** Marks the design behind an experiment updated: its run ended or a person changed its model. */
async function touch({ db, experimentId }: { db: Db; experimentId: string }) {

    await (await collection({ db })).updateOne({ experimentId }, { $set: { updatedAt: new Date() } });
}

/** A design with its experiment: what there is to erase of it. */
export type DesignParts = Pick<DesignDocument, 'id' | 'experimentId'>;

const partsOf = ({ id, experimentId }: DesignDocument): DesignParts => ({ id, ...(experimentId ? { experimentId } : {}) });

/** Every design of a workspace, removed ones too: what there is to erase with an account. */
async function allOf({ db, workspace }: { db: Db; workspace: Workspace }) {

    return (await (await collection({ db })).find(within(workspace)).toArray()).map(partsOf);
}

/** How many designs a workspace has. Removed ones do not count. */
async function count({ db, workspace }: { db: Db; workspace: Workspace }) {

    return (await collection({ db })).countDocuments({ ...within(workspace), ...PRESENT });
}

/** The designs that accounts, or one of them, had removed by then, the oldest first. Those of the team are never among them. */
async function removedBy({ db, time, workspace }: { db: Db; time: Date; workspace?: Workspace }) {

    const documents = await (
        await collection({ db })
    )
        .find({ workspace: workspace && workspace !== 'team' ? workspace : { $exists: true }, deletedAt: { $lte: time } })
        .sort({ deletedAt: 1, id: 1 })
        .toArray();

    return documents.map(partsOf);
}

/** Takes away the chance to restore a removed design of an account, so that it can be erased. False when it was restored meanwhile. */
async function giveUp({ db, designId }: { db: Db; designId: string }) {

    const result = await (await collection({ db })).updateOne({ id: designId, workspace: { $exists: true }, deletedAt: { $exists: true } }, { $set: { erasingAt: new Date() } });

    return result.matchedCount === 1;
}

/** Erases the document of one design that was given up. Erase its experiment and chat first. */
async function eraseOne({ db, designId }: { db: Db; designId: string }) {

    await (await collection({ db })).deleteOne({ id: designId, workspace: { $exists: true }, erasingAt: { $exists: true } });
}

/**
 * Erases the documents of all designs of an account for good. Erase their experiments and chats first:
 * an experiment without a design counts as the team's.
 */
async function erase({ db, workspace }: { db: Db; workspace: Workspace }) {

    if (!workspace.startsWith('acct:')) throw new Error('Only the designs of an account can be erased');

    await (await collection({ db })).deleteMany({ workspace });
}

export const $$designs = {
    create,
    list,
    ownerOf,
    allOf,
    count,
    removedBy,
    get,
    rename,
    remove,
    restore,
    giveUp,
    eraseOne,
    erase,
    nameUnnamed,
    reserveExperiment,
    releaseExperiment,
    nextSeq,
    touch,
} as const;
