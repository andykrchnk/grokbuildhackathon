import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { $$program, $$trial } from '@repo/harness';
import { DesignPreviewZod, TrialRecordingZod, type TrialRecording } from '@repo/types';

type Result = Awaited<ReturnType<typeof $$trial.run>>;
export function recordTrial(run: Result, label: string, summary: string, diagnosis: string): TrialRecording['recordings'][number] {

    const design = DesignPreviewZod.parse(run.design);

    const spawned = run.program.operations.filter((op) => op.type === 'spawn').map($$program.boxPart);

    if (spawned.length) {

        design.parts.push(...spawned);
        design.assembly.groups.push({ name: 'Test fixtures', components: spawned.map((p) => ({ id: p.id, name: p.name, material: p.material.name })) });
    }

    const { frames, config } = run.simulation;

    // A divisor keeps the final sample and exact playback duration.
    let stride = Math.max(1, Math.floor(1 / 60 / config.timeStep));

    while (config.steps % stride || run.results.some((check) => Math.round(check.time / config.timeStep) % stride !== 0)) stride--;

    const simulation = {
        config: { ...config, steps: config.steps / stride, timeStep: config.timeStep * stride },
        frames: frames.filter((f) => f.step % stride === 0).map((f) => ({ step: f.step / stride, transforms: f.transforms, forces: f.forces, measurements: [] })),
    };

    return {
        label,
        summary,
        diagnosis,
        design,
        environment: run.environment,
        simulation,
        checks: run.results.map((r) => ({ ...r, unit: r.metric === 'speed' ? 'm/s' : r.metric === 'force' ? 'N' : 'm' })),
    };
}

export async function saveRecording(output: string, title: string, recordings: TrialRecording['recordings']) {

    const value = TrialRecordingZod.parse({ title: title.slice(0, 200), recordings });

    const tmp = join(output, '.trial-' + crypto.randomUUID());

    await writeFile(tmp, JSON.stringify(value), { flag: 'wx' });
    await rename(tmp, join(output, 'trial.json'));
}
