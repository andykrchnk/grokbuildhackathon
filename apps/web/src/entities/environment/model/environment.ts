import { useQuery } from '@tanstack/react-query';

import { getEnvironment } from '../api/environment.ts';

export const environmentKey = (experimentId: string, version = '') => ['environment', experimentId, version] as const;

/**
 * Read-only: the experiment's test environment. `version` keys the cache, so
 * the caller refetches by changing it (a finished run, a new iteration, an
 * environment the agent just set). The previous world stays on screen while
 * the same experiment refetches; another experiment never shows it.
 */
export function useEnvironment(experimentId: string | undefined, version = '') {

    return useQuery({
        queryKey: environmentKey(experimentId ?? '', version),
        queryFn: ({ signal }) => getEnvironment(experimentId ?? '', signal),
        enabled: Boolean(experimentId),
        placeholderData: (previous, query) => (query?.queryKey[1] === experimentId ? previous : undefined),
        staleTime: Infinity,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
    });
}
