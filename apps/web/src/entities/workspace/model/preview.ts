import { useQuery } from '@tanstack/react-query';

import { getExperimentPreview } from '../api/preview.ts';

import { designKeys } from './designs.ts';

/**
 * Read-only: the built model behind a design, for thumbnails. `version` (the
 * design's `updatedAt`) keys the cache, so an edited design fetches again.
 * `data` is null while the experiment has no model yet.
 */
export function useExperimentPreview(experimentId: string | undefined, { version, enabled = true }: { version?: string; enabled?: boolean } = {}) {

    return useQuery({
        queryKey: [...designKeys.all, 'preview', experimentId ?? '', version ?? ''] as const,
        queryFn: ({ signal }) => getExperimentPreview(experimentId ?? '', signal),
        enabled: Boolean(experimentId) && enabled,
        staleTime: 5 * 60_000,
        gcTime: 30 * 60_000,
        retry: 1,
    });
}

/** The cache key `useExperimentPreview` reads, for seeding demo data. */
export function experimentPreviewKey(experimentId: string, version = '') {

    return [...designKeys.all, 'preview', experimentId, version] as const;
}
