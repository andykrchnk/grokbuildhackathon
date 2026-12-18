import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

import { $$experiment, $$harness } from '@repo/harness';
import { AssemblyDefinitionZod } from '@repo/types';

const ramp = process.argv.includes('--ramp');

const target = { root: resolve(process.env.EXPERIMENTS_ROOT ?? 'experiments'), experimentId: crypto.randomUUID(), runtime: null };

const example = new URL('../../../examples/vehicle/', import.meta.url);

const design = await readFile(new URL(ramp ? '../ramp-rover/design.ts' : 'design.ts', example), 'utf8');

const assembly = AssemblyDefinitionZod.parse(JSON.parse(await readFile(new URL('assembly.json', example), 'utf8')));

await $$experiment.create(
    target,
    $$harness.plan({
        task: {
            requirements: ramp
                ? 'Design a four-wheel electric rover that travels 5 metres within 10 seconds, climbs a 15-degree ramp and reaches the elevated platform without tipping over.'
                : 'Build a vehicle that travels 5 metres in 3 seconds without tipping.',
        },
        environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
        objectives: [],
    }),
);

const run = ramp ? $$harness.design : $$harness.optimize;

await run(target, {
    signal: new AbortController().signal,
    compile: $$harness.createSandbox().compile,
    preview: () => {},
    progress: (message) => console.log(message),
    async edit(path, feedback, history) {

        const [initial, revised] = ramp ? [-2, -10] : [-8, -30];

        const speed = history.length ? revised : initial;

        for (const joint of assembly.joints) if (joint.type === 'revolute' && joint.motor) joint.motor.targetVelocity = speed;
        await writeFile(join(path, 'design.ts'), design);
        await writeFile(join(path, 'assembly.json'), JSON.stringify(assembly));
    },
});
console.log('/?experiment=' + target.experimentId);
