import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';

import { needsTerrain, terrainPlan } from './terrain.ts';

test('a generated multi-slope course is frozen for every attempt', async () => {

    const requirements = 'Design a rover that travels 5 metres within 10 seconds over a 12-degree incline and a gap.';

    expect(needsTerrain(requirements)).toBe(true);

    const target = { root: await mkdtemp(join(tmpdir(), 'course-')), experimentId: 'rover' };

    try {

        const input = await $$experiment.create(target, { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

        const response = JSON.stringify({
            width: 4,
            sections: [
                { run: 1, angle: 12 },
                { run: 1, angle: -8, gap: 0.05 },
            ],
        });

        const plan = terrainPlan(input, response);

        expect(plan.environment.objects.length).toBe(4);
        expect(() => terrainPlan(input, response.replace('12', '15'))).toThrow();
        expect(() => terrainPlan(input, response.replace('12', '90'))).toThrow();
        await $$experiment.freezeTerrain(target, plan);
        await expect($$experiment.freezeTerrain(target, plan)).rejects.toMatchObject({ code: 'EEXIST' });
        expect((await $$experiment.get(target)).environment).toEqual(plan.environment);
    } finally {

        await rm(target.root, { force: true, recursive: true });
    }
});
