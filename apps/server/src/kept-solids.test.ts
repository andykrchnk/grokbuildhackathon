import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$experiment, type KeptSolids } from '@repo/harness';

import { createSessions } from './sessions.ts';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const design = await readFile(new URL('design.ts', reference), 'utf8');

const assembly = await readFile(new URL('assembly.json', reference), 'utf8');

test('every build of a run gets the solids of the run, and no other run gets them', async () => {

    const root = await mkdtemp(join(tmpdir(), 'kept-solids-'));

    const builds: { name: string; kept?: KeptSolids }[] = [];

    const ended = new Map<string, () => void>();

    const sessions = createSessions(
        { root, emit: (event) => void (event.type === 'agent.completed' && ended.get(event.experimentId)?.()) },
        {
            hostTools: true,
            async *run({ experimentId }, tools = []) {

                const edit = tools.find(({ name }) => name === 'apply_edits')!;

                const edits = [
                    { file: 'design.ts', old_text: '', new_text: design },
                    { file: 'assembly.json', old_text: '', new_text: assembly },
                ];

                const { name } = JSON.parse(assembly);

                await edit.run({ summary: 'Build it', edits }, new AbortController().signal);
                await edit.run({ summary: 'Rename it', edits: [{ file: 'assembly.json', old_text: name, new_text: experimentId }] }, new AbortController().signal);
            },
            async cancel() {},
        },
        {
            async compile({ assembly: { name, parts } }, _, kept) {

                builds.push({ name, kept });

                const mesh = { vertices: [0, 1, 2].map((i) => ({ x: Number(i === 1), y: Number(i === 2), z: 0 })), triangles: [[0, 1, 2] as [number, number, number]] };

                return {
                    assembly: { name, groups: [{ name: 'Parts', components: parts.map((part) => ({ id: part.id, name: part.name, material: part.material.name })) }] },
                    joints: [],
                    parts: parts.map((part) => ({ ...part, mesh, colliders: [{ type: 'mesh', mesh }] })),
                };
            },
        },
    );

    /** One run for a design of its own. Returns what its builds were given. */
    async function run(experimentId: string) {

        const { promise, resolve } = Promise.withResolvers<void>();

        ended.set(experimentId, resolve);
        await $$experiment.create({ root, experimentId }, { task: { requirements: 'A wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
        await sessions.sendMessage(experimentId, 'Build a wheel');
        await promise;

        return builds.splice(0);
    }

    try {

        const first = await run('one');

        expect(first.length).toBeGreaterThan(1);
        expect(first.at(-1)?.name).toBe('one');
        expect(first[0].kept).toBeInstanceOf(Map);

        for (const { kept } of first) expect(kept).toBe(first[0].kept);

        const second = await run('two');

        for (const { kept } of second) expect(kept).not.toBe(first[0].kept);
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});
