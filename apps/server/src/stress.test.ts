import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';

import { appRouter, createContext } from './index.ts';

import type { ServerContext } from './router.ts';

const root = await mkdtemp(join(tmpdir(), 'stress-'));

afterAll(() => rm(root, { recursive: true, force: true }));

/** A bar of 100 × 10 × 10 mm. */
const mesh = {
    vertices: Array.from({ length: 8 }, (_, i) => ({ x: i & 1 ? 0.1 : 0, y: i & 2 ? 0.01 : 0, z: i & 4 ? 0.01 : 0 })),
    triangles: [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]], // prettier-ignore
};

async function experiment() {

    const experimentId = crypto.randomUUID();

    await $$experiment.create({ root, experimentId }, { task: { requirements: 'A bar' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    await writeFile(
        join(root, experimentId, 'preview.json'),
        JSON.stringify({
            revision: crypto.randomUUID(),
            assembly: { id: 'bar', name: 'Bar', groups: [{ id: 'all', name: 'All', components: [{ id: 'bar', name: 'Bar', material: 'Steel' }] }] },
            parts: [
                {
                    id: 'bar',
                    name: 'Bar',
                    material: { name: 'Steel', density: 7850, friction: 0.5 },
                    transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
                    motion: 'dynamic',
                    mesh,
                },
            ],
            joints: [],
        }),
    );

    return experimentId;
}

const bar = {
    id: 'pull',
    name: 'Shelf',
    partId: 'bar',
    requiredSafety: 2,
    holds: [{ id: 'wall', on: [{ x: 0, y: 5, z: 5 }], kind: 'fixed' as const }],
    loads: [{ id: 'books', kind: 'force' as const, on: [{ x: 50, y: 10, z: 5 }], force: { x: 0, y: -200, z: 0 } }],
};

test('a stress test is proposed, calculated, stored, opened and removed', async () => {

    const experimentId = await experiment();

    const saved: string[] = [];

    const caller = appRouter.createCaller({
        ...createContext(root),
        // The agent may be at work: a test changes nothing it works on.
        sessions: { isActive: () => true } as unknown as ServerContext['sessions'],
        snapshots: { saveSoon: (id: string) => saved.push(id), open: async () => ({ root }) } as unknown as ServerContext['snapshots'],
    });

    const setup = await caller.stress.suggest({ experimentId, partId: 'bar' });

    expect(setup).toMatchObject({ partId: 'bar', needsGrade: false });
    expect(setup.holds).toHaveLength(1);

    const { report, field } = await caller.stress.run({ experimentId, test: bar });

    // 200 N spread over a bar of 100 mm: M = F L / 2, stress = 6 M / b³.
    expect(report.figures.peakMPa).toBeGreaterThan(54);
    expect(report.figures.peakMPa).toBeLessThan(72);
    expect(report).toMatchObject({ id: 'pull', stale: false, author: 'user' });
    expect(field.points).toBeGreaterThan(100);

    expect((await caller.stress.list({ experimentId })).map(({ id }) => id)).toEqual(['pull']);
    expect((await caller.stress.open({ experimentId, id: 'pull' })).field).toEqual(field);

    await caller.stress.remove({ experimentId, id: 'pull' });
    expect(await caller.stress.list({ experimentId })).toEqual([]);
    expect(saved).toEqual([experimentId, experimentId]);
});

test('the server answers others while a test is calculated', async () => {

    const caller = appRouter.createCaller(createContext(root));

    const experimentId = await experiment();

    const answer = caller.stress.run({ experimentId, test: { ...bar, loads: [{ ...bar.loads[0], force: { x: 0, y: -123, z: 0 } }] } });

    let longest = 0,
        last = performance.now();

    const timer = setInterval(() => {

        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
    }, 5);

    const { report } = await answer;

    clearInterval(timer);
    expect(report.figures.check.ms).toBeGreaterThan(longest);
    expect(longest).toBeLessThan(250);
});

test('a stress test that cannot work is refused with the reason', async () => {

    const caller = appRouter.createCaller(createContext(root));

    const experimentId = await experiment();

    await expect(caller.stress.run({ experimentId, test: { ...bar, partId: 'shelf' } })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('no part shelf'),
    });
    await expect(caller.stress.run({ experimentId, test: { ...bar, holds: [{ ...bar.holds[0], kind: 'slides' }] } })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('Nothing stops the part'),
    });
    await expect(caller.stress.run({ experimentId, test: { ...bar, holds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.stress.open({ experimentId, id: 'nothing' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.stress.suggest({ experimentId: crypto.randomUUID(), partId: 'bar' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
