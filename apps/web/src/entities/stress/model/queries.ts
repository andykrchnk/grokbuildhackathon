import { useQuery } from '@tanstack/react-query';

import { listStressTests } from '../api/stress.ts';

export const stressKey = (experimentId: string, version = '') => ['stress', experimentId, version] as const;

/** Saved tests of a design. `version` changes when a new model or a test of the agent may have changed them. */
export function useStressTests(experimentId: string | undefined, version = '') {

    return useQuery({
        queryKey: stressKey(experimentId ?? '', version),
        queryFn: ({ signal }) => listStressTests(experimentId ?? '', signal),
        enabled: Boolean(experimentId),
        placeholderData: (previous, query) => (query?.queryKey[1] === experimentId ? previous : undefined),
        staleTime: Infinity,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
    });
}
