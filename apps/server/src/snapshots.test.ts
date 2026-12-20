import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';

import { createSnapshots } from './snapshots.ts';
import { testBackends } from './test-db.ts';

for (const backend of testBackends().filter((item) => item.name === 'mongodb')) {

    test.skipIf(!backend.available)('a fresh server restores editable sources, excludes secrets and rejects stale writes', async () => {

        const { db, close } = await backend.open();

        const root = await mkdtemp(join(tmpdir(), 'snapshot-test-'));

        try {

            const experimentId = 'rover';

            const first = createSnapshots(db, root);

            const second = createSnapshots(db, join(root, '.other'));

            const target = { root, experimentId };

            const experiment = await $$experiment.create(target, {
                task: { requirements: 'Drive' },
                environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                objectives: [],
            });

            const source = 'rover/workspace/design.ts';

            await writeFile(join(root, source), '// design');
            await writeFile(join(root, 'rover/workspace/.env'), 'private');

            const candidate = join(experimentId, 'unreviewed-' + crypto.randomUUID());

            await mkdir(join(root, candidate));
            await writeFile(join(root, candidate, 'compiled.json'), '{}');
            await writeFile(join(root, candidate, 'design.ts'), '// pending');
            await writeFile(join(root, candidate, 'assembly.json'), '{}');
            await writeFile(join(root, candidate, '.env'), 'private');
            await first.save(experimentId);

            const local = await first.open(experimentId);

            const remote = await second.open(experimentId);

            expect(await readFile(join(remote.root, candidate, 'design.ts'), 'utf8')).toBe('// pending');
            expect(await readFile(join(remote.root, candidate, 'compiled.json'), 'utf8')).toBe('{}');
            expect(await readFile(join(remote.root, candidate, 'assembly.json'), 'utf8')).toBe('{}');
            expect(await Bun.file(join(remote.root, candidate, '.env')).exists()).toBe(false);
            expect(await second.list()).toEqual([experiment]);
            expect(await readFile(join(remote.root, source), 'utf8')).toBe('// design');
            expect(await Bun.file(join(remote.root, 'rover/workspace/.env')).exists()).toBe(false);
            await writeFile(join(remote.root, source), '// edited');
            await second.save(experimentId, remote);
            await expect(first.save(experimentId, local)).rejects.toThrow('changed');

            const latest = await first.open(experimentId);

            expect(await readFile(join(latest.root, source), 'utf8')).toBe('// edited');
            await symlink(join(root, source), join(latest.root, 'rover/preview.json'));
            await expect(first.save(experimentId, latest)).rejects.toThrow('Invalid experiment file');
        } finally {

            await close();
            await rm(root, { recursive: true, force: true });
        }
    });
}
