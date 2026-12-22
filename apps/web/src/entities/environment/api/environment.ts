import { z } from 'zod';

import { EnvironmentZod, type Environment } from '@repo/types';
import { apiFetch } from '@/shared/api/http';

/** The fixed test world of an experiment: gravity and the colliders every simulation uses. */
export async function getEnvironment(experimentId: string, signal?: AbortSignal): Promise<Environment> {

    const response = await apiFetch('/trpc/experiment.get?input=' + encodeURIComponent(JSON.stringify({ experimentId })), {
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });

    if (!response.ok) throw new Error('Could not load the test environment');

    return z.object({ result: z.object({ data: z.object({ environment: EnvironmentZod }) }) }).parse(await response.json()).result.data.environment;
}
