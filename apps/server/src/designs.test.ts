import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { DESIGN_NAME_MAX } from '@repo/types';

import { appRouter, createContext } from './index.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

test('design procedures need configured storage', async () => {

    const caller = appRouter.createCaller(createContext(tmpdir()));

    await expect(caller.design.list()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
});

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('designs on ' + backend.name, () => {

        let database: TestDatabase;

        let root: string;

        beforeEach(async () => {

            database = await backend.open();
            root = await mkdtemp(join(tmpdir(), 'designs-test-'));
        });

        afterEach(async () => {

            await database.close();
            await rm(root, { recursive: true, force: true });
        });

        const caller = () => appRouter.createCaller({ ...createContext(root), db: database.db });

        test('creates, lists newest first and gets designs', async () => {

            const first = await caller().design.create({ name: '  Lever  ' });

            await Bun.sleep(5);

            const second = await caller().design.create({ name: 'Crane' });

            expect(first).toMatchObject({ name: 'Lever' });
            expect(first.experimentId).toBeUndefined();
            expect((await caller().design.list()).map((design) => design.id)).toEqual([second.id, first.id]);
            expect(await caller().design.get({ designId: first.id })).toEqual(first);
        });

        test('rejects blank and too-long names', async () => {

            await expect(caller().design.create({ name: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(caller().design.create({ name: 'x'.repeat(DESIGN_NAME_MAX + 1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            expect(await caller().design.create({ name: 'x'.repeat(DESIGN_NAME_MAX) })).toMatchObject({ name: 'x'.repeat(DESIGN_NAME_MAX) });
        });

        test('unknown and malformed design IDs', async () => {

            await expect(caller().design.get({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().chat.history({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.get({ designId: '../bad' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        });
    });
}
