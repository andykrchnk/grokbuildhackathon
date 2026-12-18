import { copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

import { $$experiment, $$harness } from '@repo/harness';

const target = { root: resolve(process.env.EXPERIMENTS_ROOT ?? 'experiments'), experimentId: crypto.randomUUID() };

await $$experiment.create(target, {
    task: { requirements: 'Simulate an 800 mm pendulum released from 30 degrees under gravity.' },
    environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
    objectives: [],
});
await $$experiment.edit(
    target,
    async (dir) => {

        for (const file of ['assembly.json', 'design.ts']) await copyFile(new URL('../../../examples/pendulum/' + file, import.meta.url), join(dir, file));
    },
    new AbortController().signal,
    $$harness.createSandbox().compile,
);
console.log('/?experiment=' + target.experimentId);
