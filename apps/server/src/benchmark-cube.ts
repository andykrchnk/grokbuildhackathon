import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $$experiment, $$harness } from '@repo/harness';

import { createAgentProvider } from './agent-provider.ts';
import { createSessions } from './sessions.ts';

const requirements = 'Create a solid aluminum cube measuring 100 × 100 × 100 mm, with a 40 mm cylindrical hole through its center.';

const provider = createAgentProvider(process.env);

if (!provider) throw new Error('Configure AGENT_PROVIDER before running the live benchmark.');

const root = await mkdtemp(join(tmpdir(), 'cube-benchmark-'));

const experimentId = 'cube';

try {

    const done = Promise.withResolvers<boolean>();

    const elapsed: Record<string, number> = {};

    const sessions = createSessions(
        {
            root,
            emit(event) {

                elapsed[event.type] ??= Math.round(performance.now() - start);

                if (event.type === 'agent.completed') done.resolve(Boolean(event.preview));

                if (event.type === 'agent.failed' || event.type === 'agent.cancelled') done.resolve(false);
            },
        },
        provider,
        $$harness.createSandbox(),
    );

    const start = performance.now();

    await $$experiment.create(
        { root, experimentId },
        {
            task: { requirements },
            environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
            objectives: [],
        },
    );
    await sessions.sendMessage(experimentId, requirements);

    const success = await done.promise;

    console.log(JSON.stringify({ firstEventMs: elapsed }));

    if (!success) throw new Error('The run did not produce a saved preview.');

    const preview = await $$experiment.preview({ root, experimentId });

    console.log(JSON.stringify(preview.parts.map(({ name, material, mesh }) => ({ name, material: material.name, triangles: mesh.triangles.length }))));
} finally {

    await rm(root, { force: true, recursive: true });
}
