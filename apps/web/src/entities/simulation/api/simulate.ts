import { z } from 'zod';

import { SimulationResultZod } from '@repo/types';
import type { AppRouter } from '@/shared/api/router';

type Api = ReturnType<AppRouter['createCaller']>;

export class StalePreviewError extends Error {}

export async function simulate(input: Parameters<Api['experiment']['simulate']>[0], signal: AbortSignal) {

    const response = await fetch('/trpc/experiment.simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal });

    if (response.status === 409) throw new StalePreviewError();

    if (!response.ok) throw new Error('Simulation unavailable');

    return z.object({ result: z.object({ data: SimulationResultZod }) }).parse(await response.json()).result.data;
}
