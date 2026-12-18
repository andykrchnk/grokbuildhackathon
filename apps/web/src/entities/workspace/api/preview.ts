import { z } from 'zod';

import { DesignPreviewZod, type DesignPreview } from '@repo/types';
import { apiFetch } from '@/shared/api/http';

import { DesignError } from './designs.ts';

/**
 * The latest built model of an experiment, or null when the experiment has
 * no snapshot yet (the server answers 404 until the agent builds something).
 */
export async function getExperimentPreview(experimentId: string, signal?: AbortSignal): Promise<DesignPreview | null> {

    let response: Response;

    try {

        response = await apiFetch('/trpc/experiment.preview?input=' + encodeURIComponent(JSON.stringify({ experimentId })), {
            cache: 'no-store',
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        });
    } catch {

        throw new DesignError('unavailable', 'Could not reach the server. Check your connection and try again.');
    }

    if (response.status === 404) return null;

    if (!response.ok) throw new DesignError('unavailable', 'Could not load the model preview.');

    return z.object({ result: z.object({ data: DesignPreviewZod }) }).parse(await response.json()).result.data;
}
