import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { checkTestDatabase, connectDatabase, type Database } from './db.ts';

describe('test database guard', () => {

    const appUri = 'mongodb://synthetic-user:synthetic-password@shared.proxy.rlwy.net:41234/spacexai';

    test('skips without MONGODB_TEST_URI', () => {

        expect(checkTestDatabase({ appUri })).toEqual({ type: 'skip' });
    });

    test('refuses the application database, its host and Railway hosts', () => {

        expect(checkTestDatabase({ testUri: appUri, appUri }).type).toBe('refuse');
        expect(checkTestDatabase({ testUri: 'mongodb://other:pw@shared.proxy.rlwy.net:41234/test', appUri: 'mongodb://a:b@shared.proxy.rlwy.net:41234/spacexai' }).type).toBe(
            'refuse',
        );
        expect(checkTestDatabase({ testUri: 'mongodb://u:p@mongo.railway.internal:27017' }).type).toBe('refuse');
    });

    test('allows an isolated local server', () => {

        expect(checkTestDatabase({ testUri: 'mongodb://127.0.0.1:27017', appUri })).toEqual({ type: 'run', uri: 'mongodb://127.0.0.1:27017' });
    });
});

const target = checkTestDatabase({ testUri: process.env.MONGODB_TEST_URI, appUri: process.env.MONGODB_URI });

if (target.type === 'refuse') throw new Error(`Refusing to run database tests: ${target.reason}. Use an isolated standalone MongoDB.`);

(target.type === 'run' ? describe : describe.skip)('database connection', () => {

    // A throwaway database per run; only this one is dropped.
    const dbName = 'server-test-' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);

    let database: Database | undefined;

    beforeAll(async () => {

        if (target.type === 'run') database = await connectDatabase({ uri: target.uri, dbName });
    });

    afterAll(async () => {

        if (!database) return;

        if (database.db.databaseName === dbName) await database.db.dropDatabase();
        await database.close();
    });

    test('exposes the native Db and the shared MongoClient of one connection', async () => {

        if (!database) throw new Error('Database not connected');

        expect(database.db.databaseName).toBe(dbName);
        expect(database.client.db(dbName).databaseName).toBe(dbName);

        const items = database.db.collection<{ key: string }>('roundtrip');

        await items.insertOne({ key: 'synthetic' });
        expect(await database.client.db(dbName).collection('roundtrip').countDocuments({ key: 'synthetic' })).toBe(1);
    });
});
