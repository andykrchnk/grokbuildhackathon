import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';

import { appRouter, createContext } from './index.ts';

import type { ServerContext } from './router.ts';

const root = await mkdtemp(join(tmpdir(), 'environment-'));

afterAll(() => rm(root, { recursive: true, force: true }));

async function experiment() {

    const experimentId = crypto.randomUUID();

    await $$experiment.create({ root, experimentId }, { task: { requirements: 'Climb stairs' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    return experimentId;
}

test('experiment.setEnvironment builds, saves and returns the environment', async () => {

    const experimentId = await experiment();

    const caller = appRouter.createCaller(createContext(root));

    const environment = await caller.experiment.setEnvironment({ experimentId, spec: { gravity: 'mars', features: [{ type: 'ground' }, { type: 'stairs', steps: 4, x: 2 }] } });

    expect(environment.gravity).toEqual({ x: 0, y: -3.71, z: 0 });
    expect(environment.objects).toHaveLength(6);
    expect((await caller.experiment.get({ experimentId })).environment).toEqual(environment);

    // Another experiment keeps its own world.
    const other = await experiment();

    expect((await caller.experiment.get({ experimentId: other })).environment.objects).toEqual([]);
});

test('experiment.setEnvironment refuses invalid specs, unknown experiments and active runs', async () => {

    const experimentId = await experiment();

    const caller = appRouter.createCaller(createContext(root));

    await expect(caller.experiment.setEnvironment({ experimentId, spec: { features: [{ type: 'stairs', steps: 100 }] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.experiment.setEnvironment({ experimentId: crypto.randomUUID(), spec: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const busy = appRouter.createCaller({ ...createContext(root), sessions: { isActive: () => true } as unknown as ServerContext['sessions'] });

    await expect(busy.experiment.setEnvironment({ experimentId, spec: {} })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await caller.experiment.get({ experimentId })).environment.objects).toEqual([]);
});
