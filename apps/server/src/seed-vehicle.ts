import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

import { $$experiment, $$harness } from '@repo/harness';
import { AssemblyDefinitionZod } from '@repo/types';

const target = { root: resolve(process.env.EXPERIMENTS_ROOT ?? 'experiments'), experimentId: crypto.randomUUID(), runtime: null };

const example = new URL('../../../examples/vehicle/', import.meta.url);

const design = await readFile(new URL('design.ts', example), 'utf8');

const assembly = AssemblyDefinitionZod.parse(JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')));

await $$experiment.create(
    target,
    $$harness.plan({
        task: { requirements: 'Build a vehicle that travels 5 metres in 3 seconds without tipping.' },
        environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
        objectives: [],
    }),
);
await $$harness.optimize(target, {
    signal: new AbortController().signal,
    compile: $$harness.createSandbox().compile,
    preview: () => {},
    progress: (message) => console.log(message),
    async edit(path, feedback, history) {

        const speed = history.length ? -30 : -8;

        for (const joint of assembly.joints) if (joint.type === 'revolute' && joint.motor) joint.motor.targetVelocity = speed;
        await writeFile(join(path, 'design.ts'), design);
        await writeFile(join(path, 'assembly.json'), JSON.stringify(assembly));
    },
});
console.log('/?experiment=' + target.experimentId);
