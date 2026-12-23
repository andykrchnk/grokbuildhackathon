import type { Role, SignInProvider } from '@repo/types';

import type { Collection, Db } from 'mongodb';
import type { Workspace } from './access.ts';

// The accounts of people who sign in with Google or GitHub. A record says only which person at which service
// an account belongs to: no name, no email address and no token is kept. All of them are in memory, because
// every request asks whether its account still exists.

export type AccountId = Exclude<Workspace, 'team'>;

/** A person as the service knows them. `subject` is the number or text it never gives to anybody else. */
export interface Subject {
    provider: SignInProvider;
    subject: string;
}

export interface AccountDocument extends Subject {
    _id: AccountId;
    createdAt: Date;
    /** The last sign-in. */
    lastSeenAt?: Date;
    /** Since when it is being deleted. From then on it counts as unknown. */
    deletingAt?: Date;
}

export const ACCOUNTS_COLLECTION = 'auth_accounts';

const DEFAULT_MAX_ACCOUNTS = 200;

type Env = Readonly<Record<string, string | undefined>>;

export interface AccountSettings {
    /** Numeric IDs, because a GitHub name can be given up and taken by somebody else. */
    adminGithubIds: ReadonlySet<string>;
    /** Accounts of people who are no admins. */
    max: number;
}

/** Reads ADMIN_GITHUB_IDS and MAX_ACCOUNTS. An error names the variable and the position, never the value. */
export function readAccountSettings(env: Env): AccountSettings {

    const ids = env.ADMIN_GITHUB_IDS?.trim()
        ? env.ADMIN_GITHUB_IDS.split(',').map((entry, index) => {

              const id = entry.trim();

              if (!/^[1-9]\d{0,15}$/.test(id)) throw new Error(`ADMIN_GITHUB_IDS needs numeric GitHub IDs separated by commas, and entry ${index + 1} is not one`);

              return id;
          })
        : [];

    const max = env.MAX_ACCOUNTS?.trim() || String(DEFAULT_MAX_ACCOUNTS);

    if (!/^\d{1,6}$/.test(max)) throw new Error('MAX_ACCOUNTS must be a whole number, and 0 takes no new accounts');

    return { adminGithubIds: new Set(ids), max: Number(max) };
}

function isDuplicateKey(error: unknown) {

    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export type Accounts = ReturnType<typeof createAccounts>;

/** Without a database nobody can get an account; checking the settings needs none. */
export function createAccounts(db: Db | undefined, { adminGithubIds, max }: AccountSettings) {

    const records = new Map<string, AccountDocument>();

    // Two answers for one new person must not end in two accounts.
    const creating = new Map<string, { person: Subject; created: Promise<AccountDocument | undefined> }>();

    function collection(): Collection<AccountDocument> {

        if (!db) throw new Error('Accounts need a database');

        return db.collection<AccountDocument>(ACCOUNTS_COLLECTION);
    }

    const isAdmin = ({ provider, subject }: Subject) => provider === 'github' && adminGithubIds.has(subject);

    async function load() {

        await collection().createIndex({ provider: 1, subject: 1 }, { unique: true });

        for (const account of await collection().find({}).toArray()) records.set(account._id, account);
    }

    /** The account of a person, also one that is being deleted. */
    function find({ provider, subject }: Subject) {

        for (const account of records.values()) if (account.provider === provider && account.subject === subject) return account;

        return undefined;
    }

    /** An account that may be used. */
    function get(id: string) {

        const account = records.get(id);

        return account?.deletingAt ? undefined : account;
    }

    /** Asked on every request, so an ID taken off the list ends the rights of an open session too. */
    function roleOf(id: string): Role | undefined {

        const account = get(id);

        return account && (isAdmin(account) ? 'admin' : 'member');
    }

    function hasRoom() {

        const people: Subject[] = [...records.values(), ...Array.from(creating.values(), ({ person }) => person)];

        return people.filter((person) => !isAdmin(person)).length < max;
    }

    async function create({ provider, subject }: Subject) {

        const now = new Date();

        const account: AccountDocument = { _id: `acct:${crypto.randomUUID()}`, provider, subject, createdAt: now, lastSeenAt: now };

        try {

            await collection().insertOne({ ...account });
        } catch (error) {

            // The driver's error holds the ID of the person, so it must not travel on.
            if (!isDuplicateKey(error)) throw new Error('Could not store an account', { cause: error instanceof Error ? error.name : undefined });

            // An earlier try was stored although its answer got lost.
            const stored = await collection().findOne({ provider, subject });

            if (stored) records.set(stored._id, stored);

            return stored ? get(stored._id) : undefined;
        }

        records.set(account._id, account);

        return account;
    }

    /**
     * The account of a person who proved who they are, made on their first sign-in. Undefined when there is no
     * room for a new one, `mayCreate` refuses it, or the last one is still being deleted. Admins always get in.
     */
    async function signIn(person: Subject, mayCreate = () => true): Promise<AccountDocument | undefined> {

        const known = find(person);

        if (known) {

            const lastSeenAt = new Date();

            known.lastSeenAt = lastSeenAt;
            // Only for the operator, so it stops nobody from signing in.
            await collection()
                .updateOne({ _id: known._id }, { $set: { lastSeenAt } })
                .catch(() => undefined);

            return get(known._id);
        }

        const key = person.provider + ' ' + person.subject;

        const running = creating.get(key);

        if (running) return running.created;

        if (!isAdmin(person) && !(hasRoom() && mayCreate())) return undefined;

        const created = create(person).finally(() => creating.delete(key));

        creating.set(key, { person, created });

        return created;
    }

    /** Ends every session of the account at once. What belongs to it can go afterwards, also after a restart. */
    async function beginDeletion(id: string) {

        const account = get(id);

        if (!account) return;

        const deletingAt = new Date();

        account.deletingAt = deletingAt;

        try {

            await collection().updateOne({ _id: account._id }, { $set: { deletingAt } });
        } catch (error) {

            // Nothing is deleted yet, so the person goes on as before.
            delete account.deletingAt;
            throw error;
        }
    }

    /** Removes the record, as the last step. The person may then sign in again as somebody new. */
    async function finishDeletion(id: string) {

        const account = records.get(id);

        if (!account?.deletingAt) return;

        await collection().deleteOne({ _id: account._id });
        records.delete(id);
    }

    /** Accounts whose deletion was interrupted. */
    function unfinished() {

        return [...records.values()].filter((account) => account.deletingAt).map((account) => account._id);
    }

    return { load, find, get, roleOf, isAdmin, signIn, beginDeletion, finishDeletion, unfinished };
}
