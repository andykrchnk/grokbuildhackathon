import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { AgentModelZod, ModelIdZod, ProviderIdZod, type ProviderId } from '@repo/types';

import type { Db } from 'mongodb';

// Where the providers a user connected are kept, with their keys. The file of the local modes is in
// local-connections.ts, which the production server never loads.

export const ConnectionRecordZod = z.object({
    provider: ProviderIdZod,
    apiKey: z.string().min(1).optional(),
    baseUrl: z.string().optional(),
    model: ModelIdZod.optional(),
    /** What the model switch offers. */
    models: z.array(AgentModelZod).optional(),
    quickModel: ModelIdZod.optional(),
});
export type ConnectionRecord = z.infer<typeof ConnectionRecordZod>;

/**
 * What a store keeps for one user. The connection in use lies at the top, as it did when there was only one, so an
 * older server still finds it. Without it, the user runs on the provider of the server and has others for a team.
 */
export type StoredConnections = (ConnectionRecord & { others?: ConnectionRecord[] }) | { provider?: undefined; others: ConnectionRecord[] };

/** The same to work with. There is one connection per provider at most. */
export interface Connected {
    inUse?: ConnectionRecord;
    others: ConnectionRecord[];
}

export function unpackConnections(stored: StoredConnections | undefined): Connected {

    if (!stored?.provider) return { others: stored?.others ?? [] };

    const { others = [], ...inUse } = stored;

    return { inUse, others };
}

/** Undefined when nothing is connected. */
export function packConnections({ inUse, others }: Connected): StoredConnections | undefined {

    if (inUse) return { ...inUse, ...(others.length && { others }) };

    return others.length ? { others } : undefined;
}

const OthersZod = z.object({ others: z.array(z.unknown()) });

/** Reads what a store kept. A connection that cannot be read counts as absent and takes none of the others with it. */
export function readConnections(kept: unknown): StoredConnections | undefined {

    const inUse = ConnectionRecordZod.safeParse(kept).data;

    const others = new Map<ProviderId, ConnectionRecord>();

    for (const entry of OthersZod.safeParse(kept).data?.others ?? []) {

        const record = ConnectionRecordZod.safeParse(entry).data;

        if (record && record.provider !== inUse?.provider && !others.has(record.provider)) others.set(record.provider, record);
    }

    return packConnections({ inUse, others: [...others.values()] });
}

/** Keeps the connections of each user together. What cannot be read counts as absent. */
export interface ConnectionStore {
    load(owner: string): Promise<StoredConnections | undefined>;
    save(owner: string, stored: StoredConnections): Promise<void>;
    remove(owner: string): Promise<void>;
}

/** Forgets everything with the process. */
export function createMemoryStore(): ConnectionStore {

    const kept = new Map<string, StoredConnections>();

    return {
        load: async (owner) => kept.get(owner),
        async save(owner, stored) {

            kept.set(owner, stored);
        },
        async remove(owner) {

            kept.delete(owner);
        },
    };
}

const NONCE_BYTES = 12;

const TAG_BYTES = 16;

/**
 * Seals text with AES-256-GCM. The owner is part of the seal, so a sealed record that was
 * moved to another user in the database does not open.
 */
export function createSeal(secret: string) {

    const key = Buffer.from(hkdfSync('sha256', secret, '', 'tendonai provider connections v1', 32));

    return {
        close(owner: string, text: string) {

            const nonce = randomBytes(NONCE_BYTES);

            const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(owner));

            return Buffer.concat([nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
        },
        /** Throws when anything about it was changed, or when it was sealed with another secret. */
        open(owner: string, sealed: string) {

            const data = Buffer.from(sealed, 'base64url');

            const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
                .setAAD(Buffer.from(owner))
                .setAuthTag(data.subarray(-TAG_BYTES));

            return decipher.update(data.subarray(NONCE_BYTES, -TAG_BYTES), undefined, 'utf8') + decipher.final('utf8');
        },
    };
}

/** Keeps the records in the shared database, where nobody can read them without the server's secret. */
export function createSealedStore(db: Db, secret: string): ConnectionStore {

    const collection = db.collection<{ _id: string; sealed: string; updatedAt: Date }>('provider_connections');

    const seal = createSeal(secret);

    let warned = false;

    function open(owner: string, sealed: string) {

        try {

            return readConnections(JSON.parse(seal.open(owner, sealed)));
        } catch {

            return undefined;
        }
    }

    return {
        async load(owner) {

            const document = await collection.findOne({ _id: owner });

            if (!document) return undefined;

            const stored = open(owner, document.sealed);

            // Expected after SESSION_SECRET changed. The page asks for the status often, so say it once.
            if (!stored && !warned) console.warn('A stored provider connection could not be opened. Its user has to connect again.');
            warned ||= !stored;

            return stored;
        },
        async save(owner, stored) {

            await collection.updateOne({ _id: owner }, { $set: { sealed: seal.close(owner, JSON.stringify(stored)), updatedAt: new Date() } }, { upsert: true });
        },
        async remove(owner) {

            await collection.deleteOne({ _id: owner });
        },
    };
}

/** The store of a server others host. Without a secret to seal them with, records live only as long as the process. */
export function createServerStore(db: Db, secret: string | undefined): ConnectionStore {

    return secret ? createSealedStore(db, secret) : createMemoryStore();
}
