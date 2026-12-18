import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { DesignRecord } from '@repo/types';

import { createDesign, DesignError, getDesign, listDesigns } from '../api/designs.ts';

import { checkDesignName } from './name.ts';

export const designKeys = {
    all: ['designs'] as const,
    list: () => [...designKeys.all, 'list'] as const,
    one: (designId: string) => [...designKeys.all, 'one', designId] as const,
};

/** Retry transient failures once; a missing design or invalid name is final. */
function retry(count: number, error: Error) {

    return !(error instanceof DesignError && error.kind !== 'unavailable') && count < 1;
}

/** Every design, newest first. */
export function useDesigns() {

    return useQuery({ queryKey: designKeys.list(), queryFn: listDesigns, retry });
}

/** One design by id; `error.kind === 'not-found'` for a missing id. */
export function useDesign(designId: string | undefined) {

    const client = useQueryClient();

    return useQuery({
        queryKey: designKeys.one(designId ?? ''),
        queryFn: () => getDesign(designId ?? ''),
        enabled: Boolean(designId),
        retry,
        initialData: () => client.getQueryData<DesignRecord[]>(designKeys.list())?.find((design) => design.id === designId),
        initialDataUpdatedAt: () => client.getQueryState(designKeys.list())?.dataUpdatedAt,
    });
}

/** Creates a design from a raw name; rejects blank or over-long names without a request. */
export function useCreateDesign() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async (name: string) => {

            const check = checkDesignName(name);

            if (!check.ok) throw new DesignError('invalid', check.message);

            return createDesign({ name: check.name });
        },
        retry: false,
        onSuccess: (design) => {

            client.setQueryData(designKeys.one(design.id), design);
            client.setQueryData<DesignRecord[]>(designKeys.list(), (list) => (list ? [design, ...list.filter((item) => item.id !== design.id)] : list));
            void client.invalidateQueries({ queryKey: designKeys.list() });
        },
    });
}

/** Marks the design's cached copies stale after a run links or touches it. */
export function useRefreshDesign() {

    const client = useQueryClient();

    return (designId: string) => void client.invalidateQueries({ queryKey: designKeys.all, predicate: (query) => query.queryKey[1] === 'list' || query.queryKey[2] === designId });
}
