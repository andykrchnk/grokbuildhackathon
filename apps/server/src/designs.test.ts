import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { DESIGN_NAME_MAX } from '@repo/types';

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

        test('deletion removes only the chosen project and blocks its old links', async () => {

            const api = caller();

            const keep = await api.design.create({ name: 'Rover' });

            const remove = await api.design.create({ name: 'Rover' });

            const input = { designId: remove.id };

            await api.design.delete(input);
            await api.design.delete(input);
            expect(await api.design.list()).toEqual([keep]);
            await expect(api.design.get(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(api.chat.history(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        });

        test('creates, lists newest first and gets designs', async () => {

            const first = await caller().design.create({ name: '  Lever  ' });

            await Bun.sleep(5);

            const second = await caller().design.create({ name: 'Crane' });

            expect(first).toMatchObject({ name: 'Lever' });
            expect(first.experimentId).toBeUndefined();
            expect((await caller().design.list()).map((design) => design.id)).toEqual([second.id, first.id]);
            expect(await caller().design.get({ designId: first.id })).toEqual(first);
        });

        test('names blank projects once from their first request and preserves explicit titles', async () => {

            const created = await caller().design.create({});

            expect(created.name).toBe('Untitled project');

            const reserve = (designId: string, requirements: string) => $$designs.reserveExperiment({ db: database.db, designId, experimentId: crypto.randomUUID(), requirements });

            expect(await reserve(created.id, 'Please design a four-bar windshield wiper that sweeps 70 degrees.')).toBe(true);
            expect(await reserve(created.id, 'Build a motor')).toBe(false);
            expect((await caller().design.get({ designId: created.id })).name).toBe('Four-bar windshield wiper');

            const custom = await caller().design.create({ name: 'Custom' });

            await reserve(custom.id, 'Build a motor');
            expect((await caller().design.get({ designId: custom.id })).name).toBe('Custom');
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
