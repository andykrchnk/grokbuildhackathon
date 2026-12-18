import { TRPCError } from '@trpc/server';

import { DesignRecordZod, type DesignRecord } from '@repo/types';

import type { Collection, Db } from 'mongodb';

// Named designs (projects). The demo has no sign-in, so designs have no owner.

export interface DesignDocument {
    id: string;
    name: string;
    experimentId?: string;
    /** Last message sequence number handed out; incremented atomically. */
    messageSeq: number;
    createdAt: Date;
    updatedAt: Date;
}

export const DESIGNS_COLLECTION = 'app-designs';

export function requireDb({ db }: { db?: Db }): Db {

    if (!db) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Design storage is not configured. Set the database connection and restart the server.' });

    return db;
}

const indexed = new WeakMap<Db, Promise<Collection<DesignDocument>>>();

function collection({ db }: { db: Db }) {

    let ready = indexed.get(db);

    if (!ready) {

        const designs = db.collection<DesignDocument>(DESIGNS_COLLECTION);

        ready = Promise.all([
            designs.createIndex({ id: 1 }, { unique: true }),
            designs.createIndex({ updatedAt: -1 }),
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
        ...(document.experimentId ? { experimentId: document.experimentId } : {}),
        createdAt: document.createdAt.toISOString(),
        updatedAt: document.updatedAt.toISOString(),
    });
}

async function create({ db, name }: { db: Db; name: string }): Promise<DesignRecord> {

    const now = new Date();

    const document: DesignDocument = { id: crypto.randomUUID(), name, messageSeq: 0, createdAt: now, updatedAt: now };

    await (await collection({ db })).insertOne({ ...document });

    return toRecord(document);
}

/** All designs, most recently updated first. */
async function list({ db }: { db: Db }): Promise<DesignRecord[]> {

    const documents = await (await collection({ db })).find({}).sort({ updatedAt: -1, id: 1 }).toArray();

    return documents.map(toRecord);
}

async function get({ db, designId }: { db: Db; designId: string }): Promise<DesignRecord> {

    const document = await (await collection({ db })).findOne({ id: designId });

    return document ? toRecord(document) : notFound();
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

    const document = await (await collection({ db })).findOneAndUpdate({ id: designId }, { $inc: { messageSeq: 1 }, $set: { updatedAt: new Date() } }, { returnDocument: 'after' });

    return document ? document.messageSeq : notFound();
}

export const $$designs = { create, list, get, reserveExperiment, releaseExperiment, nextSeq } as const;
