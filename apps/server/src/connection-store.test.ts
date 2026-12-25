import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';

import { AgentModelZod, ModelIdZod, ProviderIdZod } from '@repo/types';

import {
    createSeal,
    createSealedStore,
    createServerStore,
    packConnections,
    readConnections,
    unpackConnections,
    type ConnectionRecord,
    type StoredConnections,
} from './connection-store.ts';
import { openConnectionFile } from './local-connections.ts';
import { testBackends } from './test-db.ts';

const SECRET = 'a secret of the server that is long enough';

const record: ConnectionRecord = { provider: 'openai', apiKey: 'sk-fixture-key-1234', model: 'gpt-6.2-sol' };

const folder = await mkdtemp(join(tmpdir(), 'connection-store-'));

afterAll(() => rm(folder, { recursive: true, force: true }));

test('a sealed text opens only unchanged, for its owner and with the same secret', () => {

    const seal = createSeal(SECRET);

    const sealed = seal.close('ana', 'text');

    expect(sealed).not.toBe(seal.close('ana', 'text'));
    expect(seal.open('ana', sealed)).toBe('text');
    expect(() => seal.open('ben', sealed)).toThrow();
    expect(() => createSeal(SECRET + '!').open('ana', sealed)).toThrow();

    const bytes = Buffer.from(sealed, 'base64url');

    for (let index = 0; index < bytes.length; index++) {

        const changed = Buffer.from(bytes);

        changed[index]! ^= 1;
        expect(() => seal.open('ana', changed.toString('base64url'))).toThrow();
    }

    for (const text of ['', 'short', sealed.slice(0, 30)]) expect(() => seal.open('ana', text)).toThrow();
});

describe('what is kept for a user', () => {

    const xai: ConnectionRecord = { provider: 'xai', apiKey: 'xai-fixture-key-5678', model: 'grok-4.7' };

    /** What a server read before there could be more than one connection. */
    const OldRecordZod = z.object({
        provider: ProviderIdZod,
        apiKey: z.string().min(1).optional(),
        baseUrl: z.string().optional(),
        model: ModelIdZod.optional(),
        models: z.array(AgentModelZod).optional(),
        quickModel: ModelIdZod.optional(),
    });

    test('from before there could be more than one provider is read as it is', () => {

        const old = { ...record, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', detail: '' }], quickModel: 'gpt-6-luna' };

        expect(readConnections(old)).toEqual(old);
        expect(readConnections(old)).not.toHaveProperty('others');
        expect(unpackConnections(readConnections(old))).toEqual({ inUse: old, others: [] });
    });

    test('has the one in use where an older server looks for it', () => {

        const stored = packConnections({ inUse: record, others: [xai] });

        expect(OldRecordZod.parse(JSON.parse(JSON.stringify(stored)))).toEqual(record);
        expect(unpackConnections(readConnections(stored))).toEqual({ inUse: record, others: [xai] });

        // Without one the older server finds none, as before.
        const forTeam = packConnections({ others: [xai] });

        expect(OldRecordZod.safeParse(forTeam).success).toBe(false);
        expect(readConnections(forTeam)).toEqual({ others: [xai] });
        expect(readConnections(forTeam)?.provider).toBeUndefined();
    });

    test('is nothing when nothing is connected', () => {

        expect(packConnections({ others: [] })).toBeUndefined();

        for (const nothing of [undefined, null, {}, [], 'text', { others: [] }, { others: 'text' }, { apiKey: 'key' }]) expect(readConnections(nothing)).toBeUndefined();
    });

    test('loses only the connection that cannot be read, and never has two to one provider', () => {

        const future = { provider: 'from the future' };

        expect(readConnections({ ...record, others: [future, xai, null, { ...xai, model: 'grok-4.6' }, record] })).toEqual({ ...record, others: [xai] });
        expect(readConnections({ ...record, others: 'text' })).toEqual(record);
        expect(readConnections({ ...future, others: [xai] })).toEqual({ others: [xai] });
    });
});

for (const backend of testBackends()) {

    describe.skipIf(!backend.available)('sealed records in ' + backend.name, () => {

        test('survive a restart, hold no key in clear text and count as absent when they cannot be opened', async () => {

            const database = await backend.open();

            const warn = spyOn(console, 'warn').mockImplementation(() => {});

            try {

                await createSealedStore(database.db, SECRET).save('ana', record);

                const collection = database.db.collection<{ _id: string; sealed: string }>('provider_connections');

                const stored = (await collection.findOne({ _id: 'ana' }))!;

                expect(JSON.stringify(stored)).not.toContain('fixture-key');
                expect(JSON.stringify(stored)).not.toContain('openai');
                expect(await createSealedStore(database.db, SECRET).load('ana')).toEqual(record);
                expect(await createSealedStore(database.db, SECRET).load('ben')).toBeUndefined();
                expect(warn).not.toHaveBeenCalled();

                // Somebody with access to the database gives the record of Ana to Ben.
                await collection.updateOne({ _id: 'ben' }, { $set: { sealed: stored.sealed } }, { upsert: true });

                const store = createSealedStore(database.db, SECRET);

                expect(await store.load('ben')).toBeUndefined();
                expect(await store.load('ben')).toBeUndefined();
                expect(await createSealedStore(database.db, 'another secret of the server').load('ana')).toBeUndefined();
                expect(warn).toHaveBeenCalledTimes(2);
                expect(JSON.stringify(warn.mock.calls)).not.toContain('ben');

                await store.save('ben', { provider: 'xai', apiKey: 'xai-new' });
                expect((await store.load('ben'))?.provider).toBe('xai');
                await store.remove('ben');
                expect(await store.load('ben')).toBeUndefined();

                // All of one user lies in one document, behind one seal.
                const several: StoredConnections = { provider: 'xai', apiKey: 'xai-fixture-key-5678', others: [record] };

                await store.save('ben', several);
                expect(await store.load('ben')).toEqual(several);
                expect(JSON.stringify(await collection.findOne({ _id: 'ben' }))).not.toMatch(/fixture-key|openai|others/);
                await store.save('ben', { others: [record] });
                expect(await store.load('ben')).toEqual({ others: [record] });
                expect(await store.load('ana')).toEqual(record);
            } finally {

                warn.mockRestore();
                await database.close();
            }
        });

        test('are not written without a secret to seal them with', async () => {

            const database = await backend.open();

            try {

                const store = createServerStore(database.db, undefined);

                await store.save('ana', record);
                expect(await store.load('ana')).toEqual(record);
                expect(await database.db.collection<{ _id: string }>('provider_connections').findOne({ _id: 'ana' })).toBeNull();
                expect(await createServerStore(database.db, undefined).load('ana')).toBeUndefined();
            } finally {

                await database.close();
            }
        });
    });
}

describe('the file on the own computer', () => {

    test('is private, survives a restart and forgets what was removed', async () => {

        const file = join(folder, 'new/connections.json');

        const store = openConnectionFile(file);

        await store.save('*', record);
        await store.save('ana', { provider: 'demo', others: [{ provider: 'openai', apiKey: 'sk-second-key' }] });

        expect((await stat(file)).mode & 0o777).toBe(0o600);
        expect(await openConnectionFile(file).load('*')).toEqual(record);

        await store.remove('*');
        await store.remove('nobody');

        expect(await readFile(file, 'utf8')).not.toContain('fixture-key');
        expect(await openConnectionFile(file).load('*')).toBeUndefined();
        expect(await openConnectionFile(file).load('ana')).toEqual({ provider: 'demo', others: [{ provider: 'openai', apiKey: 'sk-second-key' }] });
    });

    test('closes itself to others and can be replaced when it is damaged', async () => {

        const file = join(folder, 'damaged.json');

        const warn = spyOn(console, 'warn').mockImplementation(() => {});

        try {

            await writeFile(file, '{"*": {"provider": "openai", "apiKey": "sk-half', { mode: 0o644 });
            await writeFile(file + '.tmp', 'left by a crash', { mode: 0o644 });

            const store = openConnectionFile(file);

            expect((await stat(file)).mode & 0o777).toBe(0o600);
            expect(await store.load('*')).toBeUndefined();
            expect(warn).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(warn.mock.calls)).not.toContain('sk-half');

            await store.save('*', record);
            expect((await stat(file)).mode & 0o777).toBe(0o600);
            expect(await openConnectionFile(file).load('*')).toEqual(record);

            await writeFile(file, JSON.stringify({ '*': { provider: 'from the future' } }));
            expect(await openConnectionFile(file).load('*')).toBeUndefined();
        } finally {

            warn.mockRestore();
        }
    });

    test('does not use what it could not write', async () => {

        await writeFile(join(folder, 'a file'), '');

        const store = openConnectionFile(join(folder, 'a file/connections.json'));

        await expect(store.save('*', record)).rejects.toThrow();
        expect(await store.load('*')).toBeUndefined();
    });
});
