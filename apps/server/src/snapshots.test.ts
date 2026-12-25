import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ObjectId, type Db } from 'mongodb';

import { $$experiment } from '@repo/harness';

import { $$designs } from './designs.ts';
import { createSnapshots } from './snapshots.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

import type { Workspace } from './access.ts';

const ACCOUNT = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('snapshots on ' + backend.name, () => {

        let database: TestDatabase;

        let root: string;

        beforeEach(async () => {

            database = await backend.open();
            root = await mkdtemp(join(tmpdir(), 'snapshot-test-'));
        });

        afterEach(async () => {

            await database.close();
            await rm(root, { recursive: true, force: true });
        });

        const files = () => database.db.collection<{ _id: ObjectId; filename: string; uploadDate: Date }>('experimentSnapshots.files');

        const pieces = () => database.db.collection<{ files_id: ObjectId }>('experimentSnapshots.chunks');

        const heads = () => database.db.collection<{ _id: string; version: ObjectId }>('experimentHeads');

        const stored = async (experimentId: string) => (await files().find({ filename: experimentId }).sort({ uploadDate: 1, _id: 1 }).toArray()).map(({ _id }) => String(_id));

        const newest = async (experimentId: string) => String((await heads().findOne({ _id: experimentId }))?.version);

        /** An experiment with a design in a workspace, or with none. */
        async function experiment(experimentId: string, workspace?: Workspace) {

            const { db } = database;

            if (workspace) {

                const { id: designId } = await $$designs.create({ db, workspace, name: 'Rover' });

                await $$designs.reserveExperiment({ db, designId, experimentId });
            }

            await $$experiment.create({ root, experimentId }, { task: { requirements: 'Drive' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
        }

        /** The experiments that lie restored in a store. */
        async function copies(folder: string) {

            const entries = await readdir(folder).catch(() => []);

            return (await Promise.all(entries.map((entry) => readdir(join(folder, entry))))).flat();
        }

        const edit = (folder: string, experimentId: string, text: string) => writeFile(join(folder, experimentId, 'workspace/design.ts'), text);

        const read = (folder: string, experimentId: string) => readFile(join(folder, experimentId, 'workspace/design.ts'), 'utf8');

        test('a fresh server restores editable sources, excludes secrets and rejects stale writes', async () => {

            const { db } = database;

            const first = createSnapshots(db, root);

            const second = createSnapshots(db, join(root, '.other'));

            await experiment('rover');
            await edit(root, 'rover', '// design');
            await writeFile(join(root, 'rover/workspace/.env'), 'private');

            const version = 'rover/versions/1797927631236-3e9988fc-2a13-419a-988e-b40687ef7766.json.gz';

            await mkdir(join(root, 'rover/versions'));
            await writeFile(join(root, version), 'kept');

            const model = 'rover/iterations/v1/assembly.json.gz';

            await mkdir(join(root, 'rover/iterations/v1/source'), { recursive: true });
            await writeFile(join(root, model), 'packed');

            const checks = {
                said: ['140 mm tall'],
                tests: {
                    seconds: 10,
                    part: 'post',
                    axis: 'z' as const,
                    driver: null,
                    checks: [{ metric: 'height' as const, operator: 'atMost' as const, target: 140 }],
                    unsupported: [],
                },
            };

            const waiting = [{ text: 'Rather 150 mm', tries: 0 }];

            await $$experiment.freezeChecks({ root, experimentId: 'rover' }, 1, checks);
            await $$experiment.writeUnread({ root, experimentId: 'rover' }, waiting);

            const parts = { iteration: { id: 'v1', experimentId: 'rover', createdAt: new Date().toISOString() }, evaluation: { passed: true, metrics: [] } };

            for (const [name, content] of Object.entries(parts)) await writeFile(join(root, 'rover/iterations/v1', name + '.json'), JSON.stringify(content));

            await first.save('rover');

            const local = await first.open('rover');

            const remote = await second.open('rover');

            expect((await $$experiment.get({ root: remote.root, experimentId: 'rover' })).task.requirements).toBe('Drive');
            expect((await $$experiment.get({ root: remote.root, experimentId: 'rover' })).checkSet).toEqual({ number: 2, said: checks.said });
            expect(await $$experiment.readUnread({ root: remote.root, experimentId: 'rover' })).toEqual(waiting);
            expect(await read(remote.root, 'rover')).toBe('// design');
            expect(await readFile(join(remote.root, version), 'utf8')).toBe('kept');
            expect(await readFile(join(remote.root, model), 'utf8')).toBe('packed');
            expect(await Bun.file(join(remote.root, 'rover/workspace/.env')).exists()).toBe(false);
            await edit(remote.root, 'rover', '// edited');
            await second.save('rover', remote);
            await expect(first.save('rover', local)).rejects.toThrow('changed');

            const latest = await first.open('rover');

            expect(await read(latest.root, 'rover')).toBe('// edited');
            await symlink(join(root, 'rover/workspace/design.ts'), join(latest.root, 'rover/preview.json'));
            await expect(first.save('rover', latest)).rejects.toThrow('Invalid experiment file');
        });

        test('an account keeps the newest two versions of a design, the team keeps them all', async () => {

            const { db } = database;

            const snapshots = createSnapshots(db, root);

            const owners: Record<string, Workspace | undefined> = { private: ACCOUNT, team: 'team', script: undefined };

            const saved: Record<string, string[]> = {};

            for (const [experimentId, workspace] of Object.entries(owners)) {

                await experiment(experimentId, workspace);

                for (let version = 1; version <= 4; version++) {

                    await edit(root, experimentId, '// version ' + version);
                    await snapshots.save(experimentId);
                    (saved[experimentId] ??= []).push(await newest(experimentId));
                }
            }

            expect(await stored('private')).toEqual(saved.private.slice(-2));
            expect(await stored('team')).toEqual(saved.team);
            expect(await stored('script')).toEqual(saved.script);

            // The contents of the old versions are gone too, and the newest one still opens elsewhere.
            const owned = await files().find().toArray();

            expect(await pieces().countDocuments({ files_id: { $in: owned.map(({ _id }) => _id) } })).toBe(await pieces().countDocuments({}));

            const { root: folder } = await createSnapshots(db, join(root, '.other')).open('private');

            expect(await read(folder, 'private')).toBe('// version 4');
        });

        test('a version that another server has just stored is not taken for an old one', async () => {

            const { db } = database;

            const snapshots = createSnapshots(db, root);

            await experiment('rover', ACCOUNT);
            await snapshots.save('rover');

            // As if somebody else were about to publish it: stored later than all of ours.
            const [first] = await files().find({ filename: 'rover' }).toArray();

            await files().insertOne({ ...first, _id: new ObjectId(), uploadDate: new Date(Date.now() + 60_000) });

            for (const text of ['// two', '// three']) {

                await edit(root, 'rover', text);
                await snapshots.save('rover');
            }

            expect(await stored('rover')).toHaveLength(3);
            expect(await stored('rover')).toContain(await newest('rover'));
        });

        test('an erased experiment is gone for good, a removed one too, and the others stay', async () => {

            const { db } = database;

            const other = join(root, '.other');

            const first = createSnapshots(db, root);

            const snapshots = createSnapshots(db, other);

            for (const id of ['rover', 'crane']) {

                await experiment(id, 'team');

                // Each version leaves a copy of its own on the other server.
                for (const text of ['// first', '// second']) {

                    await edit(root, id, text);
                    await first.save(id);
                    await snapshots.open(id);
                }
            }

            expect((await copies(other)).sort()).toEqual(['crane', 'crane', 'rover', 'rover']);

            await snapshots.hide('rover');
            await snapshots.erase('rover');

            expect(await stored('rover')).toEqual([]);
            expect(await heads().findOne({ _id: 'rover' })).toBeNull();
            expect(await copies(other)).toEqual(['crane', 'crane']);
            expect(await stored('crane')).toHaveLength(2);
            expect(await pieces().countDocuments({})).toBe(2);
            expect(await read((await snapshots.open('crane')).root, 'crane')).toBe('// second');

            // An erasure that broke off is done again from the start.
            await snapshots.erase('rover');
            await expect(snapshots.open('rover')).rejects.toMatchObject({ code: 'ENOENT' });
        });

        test('a save on its way is waited for and a later one refused, so nothing comes back', async () => {

            const snapshots = createSnapshots(database.db, root);

            await experiment('rover', ACCOUNT);

            const running = snapshots.save('rover');

            // Lets the save get past its first steps.
            await Bun.sleep(1);

            const erasing = snapshots.erase('rover');

            await running;
            await erasing;
            await expect(snapshots.save('rover')).rejects.toThrow('erased');

            expect(await stored('rover')).toEqual([]);
            expect(await pieces().countDocuments({})).toBe(0);
            expect(await heads().countDocuments({})).toBe(0);
        });

        test('a copy that is being restored does not outlast the erasure', async () => {

            const { db } = database;

            await experiment('rover', ACCOUNT);
            await createSnapshots(db, root).save('rover');

            const [reading, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];

            // A download that has read everything and stops short of its end.
            const slow = Object.assign(Object.create(db) as Db, {
                collection(name: string) {

                    const collection = db.collection(name);

                    if (name !== 'experimentSnapshots.chunks') return collection;

                    return Object.assign(Object.create(collection) as typeof collection, {
                        find(filter: object) {

                            const cursor = collection.find(filter);

                            const next = cursor.next.bind(cursor);

                            let reads = 0;

                            return Object.assign(cursor, {
                                async next() {

                                    const piece = await next();

                                    if (++reads === 2) {

                                        reading.resolve();
                                        await goOn.promise;
                                    }

                                    return piece;
                                },
                            });
                        },
                    });
                },
            });

            const other = join(root, '.other');

            const snapshots = createSnapshots(slow, other);

            const opening = snapshots.open('rover').catch(() => undefined);

            await reading.promise;

            const erasing = snapshots.erase('rover');

            while (await files().countDocuments({})) await Bun.sleep(1);
            // Time enough to end too early.
            await Bun.sleep(20);
            goOn.resolve();
            await Promise.all([erasing, opening]);

            expect(await copies(other)).toEqual([]);
        });
    });
}
