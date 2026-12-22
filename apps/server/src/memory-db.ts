import type { Db } from 'mongodb';

// An in-memory stand-in for the part of the MongoDB driver this server uses: equality, $in,
// $exists, $gt and $lt filters; $set, $inc and $unset updates; upserts; unique (optionally
// partial) indexes with error 11000. Tests and the local development mode run on it. It
// never opens a connection: only types come from the driver.

export type Doc = Record<string, unknown>;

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

            if ('$gt' in operators && (value === undefined || compare(value, operators.$gt) <= 0)) return false;

            if ('$lt' in operators && (value === undefined || compare(value, operators.$lt) >= 0)) return false;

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

export class MemoryCollection {
    docs: Doc[];

    indexes: UniqueIndex[] = [];

    private onChange: () => void;

    constructor(docs: Doc[] = [], onChange: () => void = () => undefined) {

        this.docs = docs;
        this.onChange = onChange;
    }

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
        this.onChange();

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
        this.onChange();

        return doc;
    }

    async findOneAndUpdate(filter: Doc, update: Record<string, Doc>) {

        const doc = this.docs.find((entry) => matches(entry, filter));

        return doc ? structuredClone(this.apply(doc, update)) : null;
    }

    async updateOne(filter: Doc, update: Record<string, Doc>, options: { upsert?: boolean } = {}) {

        const doc = this.docs.find((entry) => matches(entry, filter));

        if (doc) this.apply(doc, update);
        else if (options.upsert) await this.insertOne({ ...filter, ...update.$set });

        return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 };
    }

    async deleteOne(filter: Doc) {

        const index = this.docs.findIndex((entry) => matches(entry, filter));

        if (index < 0) return { deletedCount: 0 };

        this.docs.splice(index, 1);
        this.onChange();

        return { deletedCount: 1 };
    }

    async deleteMany(filter: Doc) {

        let deletedCount = 0;

        while ((await this.deleteOne(filter)).deletedCount) deletedCount++;

        return { deletedCount };
    }
}

/** Starts from `initial` documents per collection and reports every write to `onChange`. */
export function createMemoryDb({ initial = {}, onChange }: { initial?: Record<string, Doc[]>; onChange?: () => void } = {}) {

    const collections = new Map(Object.entries(initial).map(([name, docs]) => [name, new MemoryCollection(docs, onChange)]));

    const db = {
        collection(name: string) {

            let collection = collections.get(name);

            if (!collection) {

                collection = new MemoryCollection([], onChange);
                collections.set(name, collection);
            }

            return collection;
        },
    };

    return { db: db as unknown as Db, collections };
}
