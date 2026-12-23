import { z } from 'zod';

import { AgentError, claudeModels } from '@repo/agent';
import type { AgentModel } from '@repo/types';

const ListZod = z.object({ data: z.array(z.object({ id: z.string() })) });

/** The models for design work that a Claude API key can use. Free of charge; a refused key throws an AgentError. */
export async function listClaudeModels({
    apiKey,
    fetch = globalThis.fetch,
    signal,
}: {
    apiKey: string;
    fetch?: typeof globalThis.fetch;
    signal?: AbortSignal;
}): Promise<AgentModel[]> {

    const response = await fetch('https://api.anthropic.com/v1/models?limit=1000', { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal }).catch(
        (error: unknown) => {

            signal?.throwIfAborted();
            throw new AgentError('The Claude API did not answer. Check the internet connection, then try again.', 'unreachable', { cause: error });
        },
    );

    if (response.status === 401 || response.status === 403) throw new AgentError('Claude refused this API key. Check that it is complete and still active.', 'key_refused');

    if (response.status === 429) throw new AgentError('The Claude usage limit is reached. Try again later.', 'rate_limited');

    if (!response.ok) throw new AgentError('The Claude API reported an error (' + response.status + '). Try again later.', 'provider_failed');

    const list = ListZod.safeParse(await response.json().catch(() => undefined));

    if (!list.success) throw new AgentError('The Claude API gave an unexpected answer. Try again later.', 'provider_failed');

    const listed = new Set(list.data.data.map((model) => model.id));

    return claudeModels.filter((model) => [...listed].some((id) => id === model.id || id.startsWith(model.id + '-')));
}
