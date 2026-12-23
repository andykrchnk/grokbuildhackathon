import { expect, test } from 'bun:test';

import { createFakeDb, testBackends } from './test-db.ts';

import type { Db } from 'mongodb';

interface Item {
    _id: string;
    owner?: string;
    count?: number;
    at?: Date;
}

const items = (db: Db) => db.collection<Item>('items');

test('a condition or a change it does not know is refused, never skipped', async () => {

    const collection = items(createFakeDb().db);

    // Refused even while there is nothing to match, so no test can miss it.
    for (const filter of [
        { owner: { $regex: 'a' } },
        { owner: { $exists: true, $not: { $eq: 'a' } } },
        { $or: [{ owner: 'a' }] },
        { 'owner.name': 'a' },
        { owner: /a/ },
        { owner: {} },
        { owner: { name: 'a' } },
        { owner: ['a'] },
        { owner: { toString: 'a' } },
    ]) {

        await expect(collection.findOne(filter as never)).rejects.toThrow('does not support');
        await expect(collection.deleteMany(filter as never)).rejects.toThrow('does not support');
        await expect(collection.updateOne(filter as never, { $set: { count: 1 } })).rejects.toThrow('does not support');
        expect(() => collection.find(filter as never)).toThrow('does not support');
    }

    for (const update of [{ $push: { owner: 'a' } }, { owner: 'a' }, { $set: { 'owner.name': 'a' } }, {}])
        await expect(collection.updateOne({ _id: 'one' }, update as never)).rejects.toThrow('does not support');
});

for (const backend of testBackends()) {

    test.skipIf(!backend.available)('filters, updates and unique IDs work on ' + backend.name, async () => {

        const { db, close } = await backend.open();

        const collection = items(db);

        const ids = async (filter: object) =>
            (
                await collection
                    .find(filter as never)
                    .sort({ _id: 1 })
                    .toArray()
            ).map(({ _id }) => _id);

        try {

            await collection.insertOne({ _id: 'a', owner: 'ana', count: 1, at: new Date(1) });
            await collection.insertOne({ _id: 'b', owner: 'ben', count: 3 });
            await collection.insertOne({ _id: 'c' });

            // A missing field is null, neither more nor less than a limit and not equal to any value.
            expect(await ids({ owner: null })).toEqual(['c']);
            expect(await ids({ owner: { $exists: false } })).toEqual(['c']);
            expect(await ids({ owner: { $ne: 'ana' } })).toEqual(['b', 'c']);
            expect(await ids({ owner: { $in: ['ana', 'cyril'] } })).toEqual(['a']);
            expect(await ids({ count: { $gte: 1, $lt: 3 } })).toEqual(['a']);
            expect(await ids({ count: { $lte: 3 } })).toEqual(['a', 'b']);
            expect(await ids({ count: { $gt: '0' } })).toEqual([]);
            expect(await ids({ at: new Date(1) })).toEqual(['a']);
            expect(await collection.countDocuments({ count: { $exists: true } })).toBe(2);
            expect((await collection.find({}).sort({ count: 1 }).limit(2).toArray()).map(({ _id }) => _id)).toEqual(['c', 'a']);
            expect(await collection.findOne({ _id: 'a' }, { projection: { owner: 1 } })).toEqual({ _id: 'a', owner: 'ana' });

            await expect(collection.insertOne({ _id: 'a' })).rejects.toMatchObject({ code: 11000 });

            expect(await collection.findOneAndUpdate({ _id: 'a' }, { $inc: { count: 1 } })).toMatchObject({ count: 1 });
            expect(await collection.findOneAndUpdate({ _id: 'a' }, { $unset: { at: '' } }, { returnDocument: 'after' })).toEqual({ _id: 'a', owner: 'ana', count: 2 });

            const add = () => collection.updateOne({ _id: 'd', owner: 'dana' }, { $set: { count: 7 }, $setOnInsert: { at: new Date(2) } }, { upsert: true });

            expect(await add()).toMatchObject({ matchedCount: 0, upsertedCount: 1 });
            expect(await add()).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
            expect(await collection.findOne({ _id: 'd' })).toEqual({ _id: 'd', owner: 'dana', count: 7, at: new Date(2) });
            expect(await collection.deleteOne({ count: { $gt: 0 } })).toMatchObject({ deletedCount: 1 });
            expect(await collection.deleteMany({ _id: { $in: ['a', 'b', 'c', 'd'] } })).toMatchObject({ deletedCount: 3 });
        } finally {

            await close();
        }
    });
}
