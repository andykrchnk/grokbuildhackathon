import { MongoClient, type Db } from 'mongodb';

// Test-only. An in-memory stand-in for the subset of the MongoDB driver used by
// designs.ts and messages.ts: equality, $in and $exists filters; $set, $inc
// and $unset updates; unique (optionally partial) indexes with error 11000.

type Doc = Record<string, unknown>;

interface UniqueIndex {
    keys: string[];
    partial?: string;
}

function same(a: unknown, b: unknown) {

    return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

function matches(doc: Doc, filter: Doc) {

    return Object.entries(filter).every(([key, condition]) => {

        const value = doc[key];

        if (condition && typeof condition === 'object' && !(condition instanceof Date)) {

            const operators = condition as Doc;

            if ('$exists' in operators && (value !== undefined) !== operators.$exists) return false;

            if ('$in' in operators && !(operators.$in as unknown[]).some((entry) => same(entry, value))) return false;

            return true;
        }

        return same(value, condition);
    });
}

function compare(a: unknown, b: unknown) {

    const left = a instanceof Date ? a.getTime() : a;

    const right = b instanceof Date ? b.getTime() : b;

    if (left === right) return 0;

    return (left as number | string) < (right as number | string) ? -1 : 1;
}

class FakeCollection {
    docs: Doc[] = [];

    indexes: UniqueIndex[] = [];

    async createIndex(spec: Record<string, number>, options: { unique?: boolean; partialFilterExpression?: Doc } = {}) {

        if (options.unique) this.indexes.push({ keys: Object.keys(spec), partial: options.partialFilterExpression ? Object.keys(options.partialFilterExpression)[0] : undefined });

        return Object.keys(spec).join('_');
    }

    private checkUnique(candidate: Doc, ignore?: Doc) {

        for (const index of this.indexes) {

            if (index.partial && candidate[index.partial] === undefined) continue;

            const clash = this.docs.find(
                (doc) => doc !== ignore && (!index.partial || doc[index.partial] !== undefined) && index.keys.every((key) => same(doc[key], candidate[key])),
            );

            if (clash) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
        }
    }

    async insertOne(doc: Doc) {

        const stored = structuredClone(doc);

        this.checkUnique(stored);
        this.docs.push(stored);

        return { acknowledged: true, insertedId: stored.id };
    }

    async findOne(filter: Doc) {

        const doc = this.docs.find((entry) => matches(entry, filter));

        return doc ? structuredClone(doc) : null;
    }

    find(filter: Doc) {

        let order: [string, number][] = [];

        const cursor = {
            sort: (spec: Record<string, number>) => {

                order = Object.entries(spec);

                return cursor;
            },
            toArray: async () =>
                this.docs
                    .filter((doc) => matches(doc, filter))
                    .sort((a, b) => {

                        for (const [key, direction] of order) {

                            const result = compare(a[key], b[key]) * direction;

                            if (result) return result;
                        }

                        return 0;
                    })
                    .map((doc) => structuredClone(doc)),
        };

        return cursor;
    }

    private apply(doc: Doc, update: Record<string, Doc>) {

        const next = structuredClone(doc);

        for (const [key, value] of Object.entries(update.$set ?? {})) next[key] = structuredClone(value);

        for (const [key, value] of Object.entries(update.$inc ?? {})) next[key] = ((next[key] as number | undefined) ?? 0) + (value as number);

        for (const key of Object.keys(update.$unset ?? {})) delete next[key];

        this.checkUnique(next, doc);
        Object.keys(doc).forEach((key) => delete doc[key]);
        Object.assign(doc, next);

        return doc;
    }

    async findOneAndUpdate(filter: Doc, update: Record<string, Doc>) {

        const doc = this.docs.find((entry) => matches(entry, filter));

        return doc ? structuredClone(this.apply(doc, update)) : null;
    }

    async updateOne(filter: Doc, update: Record<string, Doc>) {

        const doc = this.docs.find((entry) => matches(entry, filter));

        if (doc) this.apply(doc, update);

        return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
    }
}

export function createFakeDb() {

    const collections = new Map<string, FakeCollection>();

    const db = {
        collection(name: string) {

            let collection = collections.get(name);

            if (!collection) {

                collection = new FakeCollection();
                collections.set(name, collection);
            }

            return collection;
        },
    };

    return { db: db as unknown as Db, collections };
}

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
