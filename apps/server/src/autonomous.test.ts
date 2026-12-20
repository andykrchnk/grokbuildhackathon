import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { test, expect } from 'bun:test';

import { DesignSourceZod } from '@repo/types';

import { develop } from './autonomous.ts';

test.skipIf(process.env.CAD_INTEGRATION !== '1')(
    'repair sees development evidence while frozen checks remain private',
    async () => {

        const root = await mkdtemp(join(tmpdir(), 'trial-'));

        try {

            const origin = { x: 0, y: 0, z: 0 };

            const pose = { position: origin, rotation: { ...origin, w: 1 } };

            const part = (id: string, motion: string) => ({ id, name: id, geometry: id, motion, transform: pose, material: { name: 'Al', density: 2700, friction: 0.5 } });

            const source = (x: number) =>
                DesignSourceZod.parse({
                    design: "import { makeBox } from 'replicad'; export function design(){const base=makeBox([-100,-10,-10],[100,0,10]); const slide=makeBox([-10,0,-10],[10,10,10]); return {base,slide};}",
                    assembly: {
                        version: 1,
                        name: 'Slider',
                        parts: [part('base', 'fixed'), part('slide', 'dynamic')],
                        joints: [{ id: 'input', type: 'prismatic', partA: 'base', partB: 'slide', axis: { ...origin, x }, frameA: pose, frameB: pose }],
                    },
                });

            const roles: string[] = [];

            const output = join(root, 'run');

            const passed = await develop('Move right', output, source(-1), async (_, role, message) => {

                roles.push(role);
                expect(message).not.toContain('privateCheck');

                if (role === 'investigator') {

                    const count = roles.filter((r) => r === 'investigator').length;

                    if (count === 1) return '{"action":"run","hypothesis":"invalid","operations":[]}';

                    if (count === 2) {

                        expect(message).toContain('invalid');

                        return JSON.stringify({
                            action: 'run',
                            hypothesis: 'Try negative input',
                            operations: [
                                { type: 'servo', jointId: 'input', target: -0.03, gain: 800, damping: 10, limit: 10 },
                                { type: 'wait', seconds: 0.5 },
                            ],
                        });
                    }

                    if (count === 3) expect(message).toContain('Try negative input');

                    return '{"action":"finish","reason":"Measured motion"}';
                }

                if (role === 'designer') return source(1);

                if (role === 'repair') {

                    expect(message).toContain('publicCheck');
                    expect(message).toContain('Try negative input');

                    return 'Reverse the guide axis.';
                }

                if (role === 'planner' && roles.filter((r) => r === 'planner').length === 1)
                    return JSON.stringify({
                        environment: { gravity: origin, objects: [] },
                        program: { timeStep: 0.01, operations: Array(25).fill({ type: 'wait', seconds: 0.1 }) },
                        checks: [{ id: 'motion', metric: 'x', subject: 'slide', start: 0, end: 1, operator: 'atLeast', target: 0.01 }],
                    });

                if (role === 'planner') expect(message).toContain('Previous proposal');

                return JSON.stringify({
                    environment: { gravity: origin, objects: [] },
                    program: {
                        timeStep: 1 / 120,
                        operations: [
                            { type: 'servo', jointId: 'input', target: 0.03, gain: 800, damping: 10, limit: 10 },
                            { type: 'wait', seconds: 0.5 },
                        ],
                    },
                    checks: [{ id: role === 'planner' ? 'publicCheck' : 'privateCheck', metric: 'x', subject: 'slide', start: 0.4, end: 0.5, operator: 'atLeast', target: 0.02 }],
                });
            });

            expect(roles).toEqual(['reviewer', 'planner', 'planner', 'investigator', 'investigator', 'investigator', 'repair', 'designer', 'investigator']);
            expect(passed).toBe(true);
            expect(await readFile(join(output, 'invalid-planner-1.json'), 'utf8')).toContain('24');
            expect(await readFile(join(output, 'trial.json'), 'utf8')).toContain('Independent evaluation');
            expect(await readFile(join(output, 'replay.html'), 'utf8')).toContain('Reverse the guide axis.');
        } finally {

            await rm(root, { recursive: true, force: true });
        }
    },
    45000,
);
