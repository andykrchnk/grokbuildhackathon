import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { $$experiment, $$harness } from '@repo/harness';
import type { DesignPreview, ExperimentEvent, SimulationFrame, StressRecord } from '@repo/types';

import { createDesignTools, type DesignToolHost } from './design-tools.ts';

// Builds and simulates the reference wheel with the real CAD runner and physics engine.
process.env.CAD_RUNTIME ??= 'process';

export const reference = new URL('../../../examples/wheel/', import.meta.url);

/** The design tools with the reference wheel, in a new workspace in this folder each time. */
export async function openDesignTools(root: string, extra: Partial<DesignToolHost> = {}) {

    const workspace = await mkdtemp(join(root, 'workspace-'));

    await writeFile(join(workspace, 'design.ts'), await readFile(new URL('design.ts', reference), 'utf8'));
    await writeFile(join(workspace, 'assembly.json'), await readFile(new URL('assembly.json', reference), 'utf8'));

    const events: ExperimentEvent[] = [];

    const experimentId = crypto.randomUUID();

    const target = { root, experimentId, emit: (event: ExperimentEvent) => void events.push(event) };

    await $$experiment.create(target, { task: { requirements: 'Spin a wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const published: DesignPreview[] = [];

    const played: SimulationFrame[] = [];

    const host: DesignToolHost = {
        target,
        workspace,
        compile: $$harness.createSandbox().compile,
        publish: (model) => void published.push(model),
        play: (model) => {

            published.push(model);

            return async (frame) => void played.push(frame);
        },
        exclusive: (change) => change(),
        ...extra,
    };

    const tools = createDesignTools(host);

    const call = (name: string, input: unknown, signal = new AbortController().signal) => tools.find((tool) => tool.name === name)!.run(input, signal);

    const files = () => readdir(join(root, experimentId));

    /** The stress tests on disk. The experiment has no saved model yet, as in the first run of a design. */
    const stressTests = async (): Promise<StressRecord[]> =>
        (await files()).includes('stress.json') ? JSON.parse(await readFile(join(root, experimentId, 'stress.json'), 'utf8')).tests : [];

    return { workspace, host, events, published, played, call, target, files, stressTests };
}
