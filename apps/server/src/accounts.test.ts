import { describe, expect, test } from 'bun:test';

import { ACCOUNTS_COLLECTION, createAccounts, readAccountSettings } from './accounts.ts';
import { createMemoryDb } from './memory-db.ts';
import { testBackends } from './test-db.ts';

const settings = { adminGithubIds: new Set(['1001']), max: 2 };

const person = (subject: string) => ({ provider: 'github' as const, subject });

describe('account settings', () => {

    test('take numeric IDs and a whole number only, without repeating what was wrong', () => {

        expect(readAccountSettings({})).toEqual({ adminGithubIds: new Set(), max: 200 });
        expect(readAccountSettings({ ADMIN_GITHUB_IDS: ' 1001, 1002 ', MAX_ACCOUNTS: '0' })).toEqual({ adminGithubIds: new Set(['1001', '1002']), max: 0 });

        for (const [ids, position] of [
            ['octocat', 1],
            ['1001,octocat', 2],
            ['1001,', 2],
            ['1001 1002', 1],
            ['0', 1],
            ['01001', 1],
            ['-5', 1],
            ['1e3', 1],
        ] as const) {

            expect(() => readAccountSettings({ ADMIN_GITHUB_IDS: ids })).toThrow(
                'ADMIN_GITHUB_IDS needs numeric GitHub IDs separated by commas, and entry ' + position + ' is not one',
            );
        }

        for (const max of ['-1', 'ten', '1.5']) expect(() => readAccountSettings({ MAX_ACCOUNTS: max })).toThrow('MAX_ACCOUNTS');
    });
});

for (const backend of testBackends()) {

    describe.skipIf(!backend.available)('accounts in ' + backend.name, () => {

        test('are one per person, also when two answers arrive together or the server starts again', async () => {

            const { db, close } = await backend.open();

            const accounts = createAccounts(db, settings);

            await accounts.load();

            const [first, second] = await Promise.all([accounts.signIn(person('1')), accounts.signIn(person('1'))]);

            expect(first).toBeDefined();
            expect(second?._id).toBe(first!._id);

            const restarted = createAccounts(db, settings);

            await restarted.load();
            expect((await restarted.signIn(person('1')))?._id).toBe(first!._id);
            expect(restarted.roleOf(first!._id)).toBe('member');

            // Stored meanwhile, although this server does not know it.
            const late = createAccounts(db, settings);

            expect((await late.signIn(person('1')))?._id).toBe(first!._id);
            await close();
        });

        test('stop at the limit, which counts no admins', async () => {

            const { db, close } = await backend.open();

            const accounts = createAccounts(db, settings);

            await accounts.load();

            const made = await Promise.all(['1001', '1', '2', '3'].map((subject) => accounts.signIn(person(subject))));

            expect(made.map((account) => Boolean(account))).toEqual([true, true, true, false]);
            expect(accounts.roleOf(made[0]!._id)).toBe('admin');
            expect(await accounts.signIn(person('1'))).toBeDefined();
            await close();
        });

        test('end with the start of their deletion, and stay ended after a restart', async () => {

            const { db, close } = await backend.open();

            const accounts = createAccounts(db, settings);

            await accounts.load();

            const { _id: id } = (await accounts.signIn(person('1')))!;

            // Nothing goes without the start.
            await accounts.finishDeletion(id);
            expect(accounts.get(id)).toBeDefined();

            await accounts.beginDeletion(id);

            const restarted = createAccounts(db, settings);

            await restarted.load();

            for (const server of [accounts, restarted]) {

                expect(server.get(id)).toBeUndefined();
                expect(server.roleOf(id)).toBeUndefined();
                expect(server.unfinished()).toEqual([id]);
                expect(await server.signIn(person('1'))).toBeUndefined();
            }

            await restarted.finishDeletion(id);
            expect(restarted.unfinished()).toEqual([]);

            const again = await restarted.signIn(person('1'));

            expect(again?._id).toBeDefined();
            expect(again?._id).not.toBe(id);
            await close();
        });
    });
}

test('an account goes on when the start of its deletion could not be stored', async () => {

    const { db, collections } = createMemoryDb();

    const accounts = createAccounts(db, settings);

    await accounts.load();

    const { _id: id } = (await accounts.signIn(person('1')))!;

    collections.get(ACCOUNTS_COLLECTION)!.updateOne = async () => {

        throw new Error('offline');
    };

    await expect(accounts.beginDeletion(id)).rejects.toThrow('offline');
    expect(accounts.roleOf(id)).toBe('member');
    expect(accounts.unfinished()).toEqual([]);
});
