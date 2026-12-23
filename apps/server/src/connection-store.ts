import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { AgentModelZod, ModelIdZod, ProviderIdZod } from '@repo/types';

import type { Db } from 'mongodb';

// Where the provider a user chose is kept, with its key. The file of the local modes is in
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

/** Keeps one record per user. A record that cannot be read counts as absent. */
export interface ConnectionStore {
    load(owner: string): Promise<ConnectionRecord | undefined>;
    save(owner: string, record: ConnectionRecord): Promise<void>;
    remove(owner: string): Promise<void>;
}

/** Forgets everything with the process. */
export function createMemoryStore(): ConnectionStore {

    const records = new Map<string, ConnectionRecord>();

    return {
        load: async (owner) => records.get(owner),
        async save(owner, record) {

            records.set(owner, record);
        },
        async remove(owner) {

            records.delete(owner);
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

    return {
        async load(owner) {

            const document = await collection.findOne({ _id: owner });

            if (!document) return undefined;

            try {

                return ConnectionRecordZod.parse(JSON.parse(seal.open(owner, document.sealed)));
            } catch {

                // Expected after SESSION_SECRET changed. The page asks for the status often, so say it once.
                if (!warned) console.warn('A stored provider connection could not be opened. Its user has to connect again.');
                warned = true;

                return undefined;
            }
        },
        async save(owner, record) {

            await collection.updateOne({ _id: owner }, { $set: { sealed: seal.close(owner, JSON.stringify(record)), updatedAt: new Date() } }, { upsert: true });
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
