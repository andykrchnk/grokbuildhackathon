import type { Db } from 'mongodb';

// An in-memory stand-in for the part of the MongoDB driver this server uses, GridFS included.
// Tests and the local development mode run on it. It never opens a connection: only types come
// from the driver. What it does not know it refuses: a condition that was skipped would match
// every document, so a guard could look right here and be open.

export type Doc = Record<string, unknown>;

type Order = Record<string, number>;

interface ReadOptions {
    sort?: Order;
    limit?: number;
    projection?: Record<string, 1>;
}

interface UniqueIndex {
    keys: string[];
    partial?: string;
}

/** An ObjectId, known by its shape. */
interface Id {
    toHexString(): string;
}

const isId = (value: unknown): value is Id => typeof value === 'object' && value !== null && 'toHexString' in value;

function isPlain(value: unknown): value is Doc {

    if (typeof value !== 'object' || value === null) return false;

    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === null || prototype === Object.prototype;
}

function refuse(what: string): never {

    throw new Error('The database in memory does not support ' + what);
}

/** A copy, so that nobody changes what is stored. An ObjectId never changes and would lose its type. */
function copy(value: unknown): unknown {

    if (Array.isArray(value)) return value.map(copy);

    if (isPlain(value)) return copyDoc(value);

    return isId(value) ? value : structuredClone(value);
}

const copyDoc = (doc: Doc): Doc => Object.fromEntries(Object.entries(doc).map(([key, value]) => [key, copy(value)]));

/** The value to compare by: dates and IDs are objects, and a missing field counts as null. */
function rank(value: unknown) {

    if (value instanceof Date) return value.getTime();

    return isId(value) ? value.toHexString() : (value ?? null);
}

const same = (a: unknown, b: unknown) => rank(a) === rank(b);

/** Orders two values of one kind; what is missing comes first. */
function compare(a: unknown, b: unknown) {

    const [left, right] = [rank(a), rank(b)] as (number | string | null)[];

    if (left === right) return 0;

    if (left === null || right === null) return left === null ? -1 : 1;

    return left < right ? -1 : 1;
}

/** Compares only values of one kind, as MongoDB does: a missing field is neither more nor less than a limit. */
const beyond = (holds: (order: number) => boolean) => (value: unknown, limit: unknown) =>
    rank(value) !== null && typeof rank(value) === typeof rank(limit) && holds(compare(value, limit));

const OPERATORS: Record<string, (value: unknown, operand: unknown) => boolean> = {
    $eq: same,
    $ne: (value, operand) => !same(value, operand),
    $in: (value, operand) => (operand as unknown[]).some((entry) => same(entry, value)),
    $exists: (value, operand) => (value !== undefined) === Boolean(operand),
    $gt: beyond((order) => order > 0),
    $gte: beyond((order) => order >= 0),
    $lt: beyond((order) => order < 0),
    $lte: beyond((order) => order <= 0),
};

function field(key: string) {

    return key.startsWith('$') || key.includes('.') ? refuse('the field ' + key) : key;
}

/** Reads a filter before any document is looked at, so an unknown condition fails even in an empty collection. */
function matcher(filter: Doc) {

    const checks = Object.entries(filter).flatMap(([name, condition]) => {

        const key = field(name);

        if (!isPlain(condition)) {

            if (typeof condition === 'object' && condition && !(condition instanceof Date) && !isId(condition)) refuse('such a condition for ' + key);

            return [(doc: Doc) => same(doc[key], condition)];
        }

        const operators = Object.entries(condition);

        if (!operators.length) refuse('an object as a condition for ' + key);

        return operators.map(([operator, operand]) => {

            const check = Object.hasOwn(OPERATORS, operator) ? OPERATORS[operator] : undefined;

            return check ? (doc: Doc) => check(doc[key], operand) : refuse('the condition ' + operator);
        });
    });

    return (doc: Doc) => checks.every((check) => check(doc));
}

/** What an upsert takes from its filter: the fields that have to be equal. */
const equalities = (filter: Doc) => Object.fromEntries(Object.entries(filter).filter(([, condition]) => !isPlain(condition)));

const CHANGES = ['$set', '$inc', '$unset', '$setOnInsert'];

function changed(doc: Doc, update: Record<string, Doc>, inserting: boolean) {

    if (!Object.keys(update).length) refuse('an update that changes nothing');

    for (const [name, values] of Object.entries(update)) {

        if (!CHANGES.includes(name)) refuse('the change ' + name);

        Object.keys(values).forEach(field);
    }

    const next = copyDoc(doc);

    for (const [key, value] of Object.entries({ ...update.$set, ...(inserting && update.$setOnInsert) })) next[key] = copy(value);

    for (const [key, value] of Object.entries(update.$inc ?? {})) next[key] = ((next[key] as number | undefined) ?? 0) + (value as number);

    for (const key of Object.keys(update.$unset ?? {})) delete next[key];

    return next;
}

function pick(doc: Doc, projection: ReadOptions['projection']) {

    if (!projection) return doc;

    if (Object.values(projection).some((value) => value !== 1)) refuse('leaving fields out');

    return Object.fromEntries(Object.entries(doc).filter(([key]) => key === '_id' || key in projection));
}

export class MemoryCollection {
    docs: Doc[];

    indexes: UniqueIndex[] = [{ keys: ['_id'], partial: '_id' }];

    private onChange: () => void;

    constructor(docs: Doc[] = [], onChange: () => void = () => undefined) {

        this.docs = docs;
        this.onChange = onChange;
    }

    async createIndex(spec: Order, options: { unique?: boolean; partialFilterExpression?: Doc } = {}) {

        if (options.unique) this.indexes.push({ keys: Object.keys(spec), partial: options.partialFilterExpression ? Object.keys(options.partialFilterExpression)[0] : undefined });

        return Object.keys(spec).join('_');
    }

    listIndexes() {

        return { toArray: async () => this.indexes.map(({ keys }) => ({ key: Object.fromEntries(keys.map((key) => [key, 1])) })) };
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

        const stored = copyDoc(doc);

        this.checkUnique(stored);
        this.docs.push(stored);
        this.onChange();

        return { acknowledged: true, insertedId: stored._id };
    }

    async findOne(filter: Doc, options: ReadOptions = {}) {

        return (await this.find(filter, { ...options, limit: 1 }).toArray())[0] ?? null;
    }

    find(filter: Doc = {}, { sort = {}, limit = 0, projection }: ReadOptions = {}) {

        const matches = matcher(filter);

        let order = Object.entries(sort);

        const read = () => {

            const found = this.docs.filter(matches).sort((a, b) => {

                for (const [key, direction] of order) {

                    const result = compare(a[key], b[key]) * direction;

                    if (result) return result;
                }

                return 0;
            });

            return found.slice(0, limit || found.length).map((doc) => copyDoc(pick(doc, projection)));
        };

        let rest: Doc[] | undefined;

        const cursor = {
            sort: (spec: Order) => {

                order = Object.entries(spec);

                return cursor;
            },
            limit: (count: number) => {

                limit = count;

                return cursor;
            },
            toArray: async () => read(),
            next: async () => (rest ??= read()).shift() ?? null,
            close: async () => undefined,
            async *[Symbol.asyncIterator]() {

                yield* read();
            },
        };

        return cursor;
    }

    async countDocuments(filter: Doc = {}) {

        return this.docs.filter(matcher(filter)).length;
    }

    private async change(filter: Doc, update: Record<string, Doc>, upsert = false) {

        const doc = this.docs.find(matcher(filter));

        const next = changed(doc ?? equalities(filter), update, !doc);

        if (!doc) {

            if (upsert) await this.insertOne(next);

            return { before: null, after: upsert ? next : null };
        }

        this.checkUnique(next, doc);

        const before = copyDoc(doc);

        Object.keys(doc).forEach((key) => delete doc[key]);
        Object.assign(doc, next);
        this.onChange();

        return { before, after: copyDoc(doc) };
    }

    async findOneAndUpdate(filter: Doc, update: Record<string, Doc>, { returnDocument, upsert }: { returnDocument?: 'before' | 'after'; upsert?: boolean } = {}) {

        const { before, after } = await this.change(filter, update, upsert);

        return returnDocument === 'after' ? after : before;
    }

    async updateOne(filter: Doc, update: Record<string, Doc>, { upsert }: { upsert?: boolean } = {}) {

        const { before, after } = await this.change(filter, update, upsert);

        const matched = before ? 1 : 0;

        return { matchedCount: matched, modifiedCount: matched, upsertedCount: !before && after ? 1 : 0 };
    }

    private remove(filter: Doc, most: number) {

        const gone = new Set(this.docs.filter(matcher(filter)).slice(0, most));

        this.docs = this.docs.filter((doc) => !gone.has(doc));

        if (gone.size) this.onChange();

        return { deletedCount: gone.size };
    }

    async deleteOne(filter: Doc) {

        return this.remove(filter, 1);
    }

    async deleteMany(filter: Doc) {

        return this.remove(filter, Infinity);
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
