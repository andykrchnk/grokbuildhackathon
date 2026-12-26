import { z } from 'zod';

import { ExperimentZod, IterationZod, MeasuredPartsZod, VersionZod, DesignPreviewZod, SimulationResultZod } from '@repo/types';
import { apiFetch } from '@/shared/api/http';
import type { AppRouter } from '@/shared/api/router';

type Api = ReturnType<AppRouter['createCaller']>;

export class StalePreviewError extends Error {}

/** Others are simulating, or this person did too often; waiting helps. */
export class SimulationBusyError extends Error {}

export async function simulate(input: Parameters<Api['experiment']['simulate']>[0], signal: AbortSignal) {

    const response = await apiFetch('/trpc/experiment.simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal });

    if (response.status === 409) throw new StalePreviewError();

    if (response.status === 429) throw new SimulationBusyError();

    if (!response.ok) throw new Error('Simulation unavailable');

    return z.object({ result: z.object({ data: SimulationResultZod }) }).parse(await response.json()).result.data;
}

async function read(path: 'get' | 'replay' | 'getIterations' | 'getVersions' | 'preview', input: { experimentId: string; iterationId?: string }, signal?: AbortSignal) {

    const response = await apiFetch('/trpc/experiment.' + path + '?input=' + encodeURIComponent(JSON.stringify(input)), { signal, cache: 'no-store' });

    if (!response.ok) throw new Error('Could not load iteration');

    return z.object({ result: z.object({ data: z.unknown() }) }).parse(await response.json()).result.data;
}

export async function replay(experimentId: string, iterationId: string, signal: AbortSignal) {

    return SimulationResultZod.parse(await read('replay', { experimentId, iterationId }, signal));
}

/** The start of the key under which every list of `history` is cached. */
export const DESIGN_HISTORY_KEY = ['iterations'] as const;

/**
 * The designs a project went through: `items` were tested, `versions` were saved without a check. `objectives` are the
 * targets that count now, and `measured` says what they are about.
 */
export async function history(experimentId: string, signal: AbortSignal) {

    const [iterations, versions, experiment] = await Promise.all([
        read('getIterations', { experimentId }, signal),
        read('getVersions', { experimentId }, signal),
        read('get', { experimentId }, signal),
    ]);

    const { objectives, tests: measured } = ExperimentZod.pick({ objectives: true }).extend({ tests: MeasuredPartsZod.optional() }).parse(experiment);

    return { items: z.array(IterationZod).parse(iterations), versions: z.array(VersionZod).parse(versions), objectives, measured };
}

/** The model of a saved iteration or version. */
export async function revisionPreview(experimentId: string, iterationId: string) {

    return DesignPreviewZod.parse(await read('preview', { experimentId, iterationId }));
}

export async function loadCourse(experimentId: string, signal?: AbortSignal) {

    const { environment, objectives } = ExperimentZod.pick({ environment: true, objectives: true }).parse(await read('get', { experimentId }, signal));

    return environment.objects.some((object) => object.id === 'ramp') ? { environment, objectives } : null;
}
