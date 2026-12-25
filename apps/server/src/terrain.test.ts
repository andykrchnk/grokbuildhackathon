import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';
import { DesignFormatError } from '@repo/types';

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

test('a refused course says what was wrong with it', () => {

    const refusal = (requirements: string, response: unknown) => {

        try {

            terrainPlan(
                { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] },
                typeof response === 'string' ? response : JSON.stringify(response),
            );
        } catch (error) {

            expect(error).toBeInstanceOf(DesignFormatError);

            return (error as Error).message;
        }

        return undefined;
    };

    const course = (section: object = {}, count = 1) => ({ width: 3, sections: Array.from({ length: count }, () => ({ run: 2, angle: 12, ...section })) });

    const request = 'Design a rover that travels 5 metres within 10 seconds over a 12-degree incline';

    expect(refusal(request, course())).toBeUndefined();
    expect(refusal('Design a 1 metre long rover that travels 5 metres within 20 seconds over bumps', course())).toBeUndefined();

    for (const [requirements, response, reason] of [
        ['Design a 1 metre long rover that drives over bumps within 20 seconds', course(), /no distance/],
        ['Design a rover that travels 5 metres over bumps', course(), /no time limit/],
        ['Design a rover that travels 150 metres within 20 seconds over bumps', course(), /150 m.*at most 100 m/],
        ['Design a rover that travels 5 metres within 45 seconds over bumps', course(), /45 s.*at most 30 s/],
        ['Design a rover that climbs 5 metres within 20 seconds over bumps', course(), /drives or travels/],
        [request, course({}, 3), /takes 7 m.*5 m/],
        [request, course({ angle: 15 }), /slope of 12°/],
        [request, course({ angle: 55 }), /at most 40°/],
        [request, course({ gap: 2 }), /gap.*at most 1 m/i],
        [request, { width: 3, sections: [] }, /no sections/],
        [request, { sections: [{ run: 2 }] }, /no usable course/],
        [request, 'I cannot do that', /no usable course/],
    ] as const)
        expect(refusal(requirements, response)).toMatch(reason);
});
