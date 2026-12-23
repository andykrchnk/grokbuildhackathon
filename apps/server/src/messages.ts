import {
    ActivityEntryZod,
    AdditionZod,
    ChatMessageZod,
    SuggestionZod,
    TeamMemberZod,
    type ActivityEntry,
    type Addition,
    type ChatMessage,
    type ChatMessageStatus,
    type ChatToolRef,
    type Suggestion,
    type TeamMember,
} from '@repo/types';

import { $$designs } from './designs.ts';

import type { Collection, Db } from 'mongodb';

// One document per chat message. Only safe tool references are stored, never
// credentials or raw tool arguments and results.

export interface MessageDocument {
    id: string;
    designId: string;
    sessionId?: string;
    role: 'user' | 'assistant';
    content: string;
    seq: number;
    status: ChatMessageStatus;
    tools: ChatToolRef[];
    /** What the run did, in order; never raw tool arguments or results. */
    activity?: ActivityEntry[];
    team?: TeamMember[];
    /** What the user wrote to the run while it worked. */
    additions?: Addition[];
    reason?: string;
    suggestions?: Suggestion[];
    finishedAt?: Date;
    iterationIndex?: number;
    /** Client ID of a user message; retries with the same ID are idempotent. */
    clientMessageId?: string;
    /** The user message an assistant message answers. */
    replyToId?: string;
    /** Changes whenever a request takes over dispatching this assistant message. */
    dispatchToken?: string;
    createdAt: Date;
    updatedAt: Date;
}

export const MESSAGES_COLLECTION = 'app-chat-messages';

export const OPEN_STATUSES = ['pending', 'streaming'] as const satisfies ChatMessageStatus[];

const indexed = new WeakMap<Db, Promise<Collection<MessageDocument>>>();

function collection({ db }: { db: Db }) {

    let ready = indexed.get(db);

    if (!ready) {

        const messages = db.collection<MessageDocument>(MESSAGES_COLLECTION);

        ready = Promise.all([
            messages.createIndex({ id: 1 }, { unique: true }),
            messages.createIndex({ designId: 1, seq: 1 }, { unique: true }),
            messages.createIndex({ designId: 1, clientMessageId: 1 }, { unique: true, partialFilterExpression: { clientMessageId: { $exists: true } } }),
            messages.createIndex({ replyToId: 1 }, { unique: true, partialFilterExpression: { replyToId: { $exists: true } } }),
        ]).then(() => messages);
        indexed.set(db, ready);
        ready.catch(() => indexed.delete(db));
    }

    return ready;
}

function isDuplicateKey(error: unknown) {

    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/**
 * The entries this version understands. Another version of the server may have stored others,
 * or null for a missing field; one such entry must not keep the whole chat from opening.
 */
function readable<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, entries: readonly T[]): T[] {

    return entries.flatMap((entry) => {

        const parsed = schema.safeParse(entry && Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== null)));

        return parsed.success ? [parsed.data] : [];
    });
}

function toChatMessage(document: MessageDocument): ChatMessage {

    const team = readable(TeamMemberZod, document.team ?? []);

    return ChatMessageZod.parse({
        id: document.id,
        designId: document.designId,
        ...(document.sessionId ? { sessionId: document.sessionId } : {}),
        role: document.role,
        content: document.content,
        seq: document.seq,
        status: document.status,
        tools: document.tools,
        ...(document.activity ? { activity: readable(ActivityEntryZod, document.activity) } : {}),
        ...(team.length ? { team } : {}),
        ...(document.additions?.length ? { additions: readable(AdditionZod, document.additions) } : {}),
        ...(document.reason ? { reason: document.reason } : {}),
        ...(document.suggestions ? { suggestions: readable(SuggestionZod, document.suggestions) } : {}),
        ...(document.finishedAt ? { finishedAt: document.finishedAt.toISOString() } : {}),
        ...(document.iterationIndex === undefined ? {} : { iterationIndex: document.iterationIndex }),
        createdAt: document.createdAt.toISOString(),
        updatedAt: document.updatedAt.toISOString(),
    });
}

async function get({ db, id }: { db: Db; id: string }) {

    return (await collection({ db })).findOne({ id });
}

async function findUser({ db, designId, clientMessageId }: { db: Db; designId: string; clientMessageId: string }) {

    return (await collection({ db })).findOne({ designId, clientMessageId });
}

/** Stores a user message once per (designId, clientMessageId); a retry returns the stored one. */
async function insertUser({ db, designId, clientMessageId, content }: { db: Db; designId: string; clientMessageId: string; content: string }) {

    const messages = await collection({ db });

    const existing = await messages.findOne({ designId, clientMessageId });

    if (existing) return { message: existing, created: false };

    const now = new Date();

    const document: MessageDocument = {
        id: crypto.randomUUID(),
        designId,
        role: 'user',
        content,
        seq: await $$designs.nextSeq({ db, designId }),
        status: 'complete',
        tools: [],
        clientMessageId,
        createdAt: now,
        updatedAt: now,
    };

    try {

        await messages.insertOne({ ...document });

        return { message: document, created: true };
    } catch (error) {

        if (!isDuplicateKey(error)) throw error;

        // A concurrent submit with the same client ID stored it first.
        const winner = await messages.findOne({ designId, clientMessageId });

        if (!winner) throw error;

        return { message: winner, created: false };
    }
}

/** Creates the one pending assistant reply to a user message; null when it already exists. */
async function insertReply({ db, designId, replyToId }: { db: Db; designId: string; replyToId: string }): Promise<MessageDocument | null> {

    const now = new Date();

    const document: MessageDocument = {
        id: crypto.randomUUID(),
        designId,
        role: 'assistant',
        content: '',
        seq: await $$designs.nextSeq({ db, designId }),
        status: 'pending',
        tools: [],
        replyToId,
        dispatchToken: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
    };

    try {

        await (await collection({ db })).insertOne({ ...document });

        return document;
    } catch (error) {

        if (isDuplicateKey(error)) return null;
        throw error;
    }
}

async function findReply({ db, designId, replyToId }: { db: Db; designId: string; replyToId: string }) {

    return (await collection({ db })).findOne({ designId, replyToId });
}

/** Takes over an undispatched reply for a new attempt; null when another request changed it first. */
async function claimReply({ db, reply }: { db: Db; reply: MessageDocument }) {

    return (await collection({ db })).findOneAndUpdate(
        {
            id: reply.id,
            sessionId: { $exists: false },
            status: reply.status,
            ...(reply.dispatchToken ? { dispatchToken: reply.dispatchToken } : { dispatchToken: { $exists: false } }),
        },
        {
            $set: { status: 'pending', content: '', tools: [], dispatchToken: crypto.randomUUID(), updatedAt: new Date() },
            // Nothing of the failed attempt belongs to the new one.
            $unset: { reason: '', finishedAt: '', activity: '', team: '', additions: '', suggestions: '', iterationIndex: '' },
        },
        { returnDocument: 'after' },
    );
}

/** Takes back a request that was refused before its run started. */
async function withdraw({ db, ids }: { db: Db; ids: string[] }) {

    await (await collection({ db })).deleteMany({ id: { $in: ids }, sessionId: { $exists: false } });
}

async function list({ db, designId }: { db: Db; designId: string }) {

    return (await collection({ db })).find({ designId }).sort({ seq: 1 }).toArray();
}

type MessagePatch = Partial<
    Pick<MessageDocument, 'sessionId' | 'content' | 'status' | 'tools' | 'activity' | 'team' | 'additions' | 'reason' | 'suggestions' | 'finishedAt' | 'iterationIndex'>
>;

/** Updates a message; with onlyOpen, a message that already finished is left untouched. */
async function update({ db, id, patch, onlyOpen = false }: { db: Db; id: string; patch: MessagePatch; onlyOpen?: boolean }) {

    const set = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

    return (await collection({ db })).findOneAndUpdate(
        { id, ...(onlyOpen ? { status: { $in: [...OPEN_STATUSES] } } : {}) },
        { $set: { ...set, updatedAt: new Date() } },
        { returnDocument: 'after' },
    );
}

/** Erases the whole chat of a design for good. */
async function eraseOf({ db, designId }: { db: Db; designId: string }) {

    await (await collection({ db })).deleteMany({ designId });
}

export const $$messages = { get, findUser, insertUser, insertReply, findReply, claimReply, withdraw, list, update, eraseOf, toChatMessage } as const;
