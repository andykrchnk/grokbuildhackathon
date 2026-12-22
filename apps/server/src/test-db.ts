import { MongoClient, type Db } from 'mongodb';

import { createMemoryDb } from './memory-db.ts';

// Test-only. Databases for the storage tests.

export const createFakeDb = () => createMemoryDb();

export interface TestDatabase {
    db: Db;
    close: () => Promise<void>;
}

export interface TestBackend {
    name: string;
    /** Real MongoDB runs only when MONGODB_TEST_URI is set. */
    available: boolean;
    open: () => Promise<TestDatabase>;
}

/** The in-memory backend always; MongoDB too when MONGODB_TEST_URI is set, in a throwaway database per open. */
export function testBackends(): TestBackend[] {

    const uri = process.env.MONGODB_TEST_URI;

    return [
        { name: 'memory', available: true, open: async () => ({ db: createFakeDb().db, close: async () => undefined }) },
        {
            name: 'mongodb',
            available: Boolean(uri),
            async open() {

                if (!uri) throw new Error('MONGODB_TEST_URI is not set');

                const client = await new MongoClient(uri).connect();

                const db = client.db('server-test-' + crypto.randomUUID());

                return {
                    db,
                    async close() {

                        await db.dropDatabase();
                        await client.close();
                    },
                };
            },
        },
    ];
}
