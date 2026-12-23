import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { DESIGN_NAME_MAX, UNNAMED_DESIGN } from '@repo/types';

import { $$designs } from './designs.ts';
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

        test('a design without a name waits for one and keeps a chosen one', async () => {

            const unnamed = await caller().design.create({});

            const named = await caller().design.create({ name: 'Crane' });

            expect(unnamed).toMatchObject({ name: UNNAMED_DESIGN, unnamed: true });
            expect(named.unnamed).toBeUndefined();

            for (const { id } of [unnamed, named]) await $$designs.nameUnnamed({ db: database.db, designId: id, name: 'Worm gear drive' });
            await $$designs.nameUnnamed({ db: database.db, designId: unnamed.id, name: 'Too late' });

            expect((await caller().design.get({ designId: unnamed.id })).unnamed).toBeUndefined();
            expect((await caller().design.list()).map((design) => design.name).sort()).toEqual(['Crane', 'Worm gear drive']);
        });

        test('rejects blank and too-long names', async () => {

            await expect(caller().design.create({ name: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(caller().design.create({ name: 'x'.repeat(DESIGN_NAME_MAX + 1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            expect(await caller().design.create({ name: 'x'.repeat(DESIGN_NAME_MAX) })).toMatchObject({ name: 'x'.repeat(DESIGN_NAME_MAX) });
        });

        test('renames a design without moving it in the list, and a later automatic name does not replace it', async () => {

            const first = await caller().design.create({});

            await Bun.sleep(5);

            const second = await caller().design.create({ name: 'Crane' });

            const renamed = await caller().design.rename({ designId: first.id, name: '  Žeriav  ' });

            expect(renamed).toMatchObject({ id: first.id, name: 'Žeriav', updatedAt: first.updatedAt });
            expect(renamed.unnamed).toBeUndefined();

            await $$designs.nameUnnamed({ db: database.db, designId: first.id, name: 'Too late' });

            expect(await caller().design.list()).toEqual([second, renamed]);
        });

        test('renaming keeps the limits of creating', async () => {

            const design = await caller().design.create({ name: 'Crane' });

            await expect(caller().design.rename({ designId: design.id, name: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(caller().design.rename({ designId: design.id, name: 'x'.repeat(DESIGN_NAME_MAX + 1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            expect(await caller().design.get({ designId: design.id })).toEqual(design);
            expect(await caller().design.rename({ designId: design.id, name: 'x'.repeat(DESIGN_NAME_MAX) })).toMatchObject({ name: 'x'.repeat(DESIGN_NAME_MAX) });
        });

        test('removes and restores a design that has no experiment yet', async () => {

            const design = await caller().design.create({ name: 'Crane' });

            await caller().design.remove({ designId: design.id });

            expect(await caller().design.list()).toEqual([]);
            await expect(caller().design.get({ designId: design.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.rename({ designId: design.id, name: 'Lever' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.remove({ designId: design.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });

            expect(await caller().design.restore({ designId: design.id })).toEqual(design);
            expect(await caller().design.list()).toEqual([design]);
            await expect(caller().design.restore({ designId: design.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        });

        test('a run that starts while a design is being removed keeps it', async () => {

            const design = await caller().design.create({ name: 'Crane' });

            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'crane' });
            await mkdir(join(root, 'crane'));

            let asked = 0;

            const assertIdle = () => {

                if (++asked === 2) throw new Error('Running');
            };

            await expect($$designs.remove({ db: database.db, storage: { store: { root } }, designId: design.id, assertIdle })).rejects.toThrow('Running');
            expect(await caller().design.get({ designId: design.id })).toMatchObject({ id: design.id, experimentId: 'crane' });
            expect(await readdir(root)).toEqual(['crane']);
        });

        test('a design whose files cannot be moved is not removed', async () => {

            const design = await caller().design.create({ name: 'Crane' });

            await $$designs.reserveExperiment({ db: database.db, designId: design.id, experimentId: 'crane' });
            await mkdir(join(root, 'crane'));
            await writeFile(join(root, '.trash'), 'not a directory');

            await expect(caller().design.remove({ designId: design.id })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
            expect(await caller().design.get({ designId: design.id })).toMatchObject({ id: design.id, experimentId: 'crane' });
        });

        test('erases every design of one account, removed ones too, and never the ones of the team', async () => {

            const { db } = database;

            const [ana, ben] = ['acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f', 'acct:9a63c1b4-1111-4c1b-9a63-5b1f0c2d4e6f'] as const;

            const [plain, removed, others, shared] = [
                await $$designs.create({ db, workspace: ana, name: 'Lever' }),
                await $$designs.create({ db, workspace: ana, name: 'Crane' }),
                await $$designs.create({ db, workspace: ben, name: 'Winch' }),
                await $$designs.create({ db, workspace: 'team', name: 'Rover' }),
            ];

            await $$designs.reserveExperiment({ db, designId: removed.id, experimentId: 'crane' });
            await $$designs.remove({ db, storage: { store: { root } }, designId: removed.id, assertIdle: () => undefined });

            const all = await $$designs.allOf({ db, workspace: ana });

            expect(all).toHaveLength(2);
            expect(all).toEqual(expect.arrayContaining([{ id: plain.id }, { id: removed.id, experimentId: 'crane' }]));

            await expect($$designs.erase({ db, workspace: 'team' })).rejects.toThrow('Only the designs of an account');
            await $$designs.erase({ db, workspace: ana });

            expect(await $$designs.allOf({ db, workspace: ana })).toEqual([]);
            await expect($$designs.restore({ db, storage: { store: { root } }, designId: removed.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            expect(await $$designs.list({ db, workspace: ben })).toEqual([others]);
            expect(await $$designs.list({ db, workspace: 'team' })).toEqual([shared]);
        });

        test('unknown and malformed design IDs', async () => {

            await expect(caller().design.rename({ designId: 'missing', name: 'Crane' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.remove({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.restore({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.remove({ designId: '../bad' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
            await expect(caller().design.get({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().chat.history({ designId: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller().design.get({ designId: '../bad' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        });
    });
}
