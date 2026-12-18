import mongoose from 'mongoose';

import type { Connection } from 'mongoose';
import type { Db, MongoClient } from 'mongodb';

/** The server's one database connection. Better Auth and app collections reuse its client. */
export interface Database {
    connection: Connection;
    db: Db;
    client: MongoClient;
    close: () => Promise<void>;
}

/** Opens one Mongoose connection and exposes its native Db and MongoClient. */
export async function connectDatabase({ uri, dbName }: { uri: string; dbName: string }): Promise<Database> {

    const connection = await mongoose.createConnection(uri, { dbName, serverSelectionTimeoutMS: 10_000 }).asPromise();

    const db = connection.db;

    if (!db) {

        await connection.close();
        throw new Error('MongoDB connection opened without a database handle');
    }

    return { connection, db, client: connection.getClient(), close: () => connection.close() };
}

function hostList(uri: string) {

    const authority = uri.replace(/^mongodb(\+srv)?:\/\//, '').split(/[/?]/)[0] ?? '';

    return authority.slice(authority.lastIndexOf('@') + 1).toLowerCase();
}

/**
 * Decides whether database tests may run. They need an isolated MongoDB in MONGODB_TEST_URI and must never touch
 * the application database in MONGODB_URI or a Railway host.
 */
export function checkTestDatabase({
    testUri,
    appUri,
}: {
    testUri?: string;
    appUri?: string;
}): { type: 'skip' } | { type: 'refuse'; reason: string } | { type: 'run'; uri: string } {

    if (!testUri) return { type: 'skip' };

    if (appUri && (testUri === appUri || hostList(testUri) === hostList(appUri))) return { type: 'refuse', reason: 'MONGODB_TEST_URI points at the MONGODB_URI server' };

    if (/rlwy\.net|railway\.(app|internal)/.test(hostList(testUri))) return { type: 'refuse', reason: 'MONGODB_TEST_URI points at a Railway host' };

    return { type: 'run', uri: testUri };
}
