import { z } from 'zod';

import { DesignPreviewZod, type MaterialChange } from '@repo/types';
import { apiFetch } from '@/shared/api/http';

/** Changes what one part is made of or how it looks, and returns the refreshed preview. */
export async function setMaterial(input: MaterialChange & { experimentId: string; partId: string }) {

    const response = await apiFetch('/trpc/experiment.setMaterial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
    });

    if (response.status === 409) throw new Error('Wait for the current run to finish.');

    if (!response.ok) throw new Error('Could not save the change.');

    return z.object({ result: z.object({ data: DesignPreviewZod.nullable() }) }).parse(await response.json()).result.data;
}
