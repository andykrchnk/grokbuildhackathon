import { TRPCError } from '@trpc/server';

import { DESIGN_NAME_MAX, DesignRecordZod, type DesignRecord } from '@repo/types';

import type { Collection, Db } from 'mongodb';

// Named designs (projects). The demo has no sign-in, so designs have no owner.

export interface DesignDocument {
    id: string;
    name: string;
    inferName?: boolean;
    deletedAt?: Date;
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

async function create({ db, name }: { db: Db; name?: string }): Promise<DesignRecord> {

    const now = new Date();

    const document: DesignDocument = { id: crypto.randomUUID(), name: name ?? 'Untitled project', inferName: name === undefined, messageSeq: 0, createdAt: now, updatedAt: now };

    await (await collection({ db })).insertOne({ ...document });

    return toRecord(document);
}

/** All designs, most recently updated first. */
async function list({ db }: { db: Db }): Promise<DesignRecord[]> {

    const documents = await (
        await collection({ db })
    )
        .find({ deletedAt: { $exists: false } })
        .sort({ updatedAt: -1, id: 1 })
        .toArray();

    return documents.map(toRecord);
}

async function get({ db, designId }: { db: Db; designId: string }): Promise<DesignRecord> {

    const document = await (await collection({ db })).findOne({ id: designId, deletedAt: { $exists: false } });

    return document ? toRecord(document) : notFound();
}

// Use the first noun phrase so naming adds no model call to the critical path.
function projectName(prompt: string) {

    const text = prompt.trim().replace(/\s+/gu, ' ');

    const subject = text.replace(
        /^(?:(?:please|can you|could you|i want|i need|i'd like|help me|let's)\s+)*(?:(?:design|build|create|generate|make|model|simulate|draw|construct|develop)\s+)?(?:me\s+)?(?:(?:a|an|the)\s+)?/iu,
        '',
    );

    const phrase = subject.split(/(?:[.!?,;:\n](?:\s|$)|\s+(?:that|which|with|using|capable of|to|so that|and then)\s+)/iu)[0].trim() || text;

    const words = phrase.split(' ').slice(0, 8).join(' ');

    const title = words.charAt(0).toUpperCase() + words.slice(1);

    return (
        title
            .slice(0, DESIGN_NAME_MAX)
            .replace(/[\uD800-\uDBFF]$/, '')
            .trimEnd() || 'Untitled project'
    );
}

/** The first successful reservation owns the title, even when two prompts race. */
async function reserveExperiment({ db, designId, experimentId, requirements }: { db: Db; designId: string; experimentId: string; requirements?: string }) {

    const designs = await collection({ db });

    const filter = { id: designId, deletedAt: { $exists: false }, experimentId: { $exists: false } };

    const link = { experimentId, updatedAt: new Date() };

    if (requirements) {

        const named = await designs.updateOne({ ...filter, inferName: true }, { $set: { ...link, name: projectName(requirements) }, $unset: { inferName: '' } });

        if (named.modifiedCount) return true;
    }

    const result = await designs.updateOne(filter, { $set: link });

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
    ).findOneAndUpdate({ id: designId, deletedAt: { $exists: false } }, { $inc: { messageSeq: 1 }, $set: { updatedAt: new Date() } }, { returnDocument: 'after' });

    return document ? document.messageSeq : notFound();
}

// A shared project can be removed without destroying its experiment history.
async function remove({ db, designId }: { db: Db; designId: string }) {

    await (await collection({ db })).updateOne({ id: designId, deletedAt: { $exists: false } }, { $set: { deletedAt: new Date() } });

    return { designId };
}

export const $$designs = { create, delete: remove, list, get, reserveExperiment, releaseExperiment, nextSeq } as const;
