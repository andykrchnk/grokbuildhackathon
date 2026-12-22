import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { DesignRecord } from '@repo/types';

import { createDesign, DesignError, getDesign, listDesigns, removeDesign, renameDesign } from '../api/designs.ts';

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

/** Longest wait for the name of a new design. */
const NAMING_MS = 60_000;

/** Every design, newest first. */
export function useDesigns() {

    return useQuery({ queryKey: designKeys.list(), queryFn: listDesigns, retry });
}

/** One design by id; `error.kind === 'not-found'` for a missing id. */
export function useDesign(designId: string | undefined) {

    const client = useQueryClient();

    return useQuery({
        queryKey: designKeys.one(designId ?? ''),
        queryFn: async () => {

            const design = await getDesign(designId ?? '');

            // The name the first prompt gives shows up in the lists as well.
            client.setQueryData<DesignRecord[]>(designKeys.list(), (list) => list?.map((item) => (item.id === design.id && item.name !== design.name ? design : item)));

            return design;
        },
        // A new design gets its name a few seconds after its first prompt.
        refetchInterval: ({ state: { data } }) => (data?.unnamed && data.experimentId && Date.now() - Date.parse(data.updatedAt) < NAMING_MS ? 1500 : false),
        enabled: Boolean(designId),
        retry,
        initialData: () => client.getQueryData<DesignRecord[]>(designKeys.list())?.find((design) => design.id === designId),
        initialDataUpdatedAt: () => client.getQueryState(designKeys.list())?.dataUpdatedAt,
    });
}

/** Creates a design from a raw name, which may be blank; rejects over-long names without a request. */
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

/** Renames a design; a blank or over-long name is rejected without a request. */
export function useRenameDesign() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async ({ designId, name }: { designId: string; name: string }) => {

            const check = checkDesignName(name);

            if (!check.ok) throw new DesignError('invalid', check.message);

            if (!check.name) throw new DesignError('invalid', 'Name the project.');

            return renameDesign({ designId, name: check.name });
        },
        retry: false,
        onSuccess: (design) => {

            client.setQueryData(designKeys.one(design.id), design);
            client.setQueryData<DesignRecord[]>(designKeys.list(), (list) => list?.map((item) => (item.id === design.id ? design : item)));
            void client.invalidateQueries({ queryKey: designKeys.list() });
        },
    });
}

/** Removes a design by id, for everyone. */
export function useRemoveDesign() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: removeDesign,
        retry: false,
        onSuccess: (_, designId) => {

            client.setQueryData<DesignRecord[]>(designKeys.list(), (list) => list?.filter((item) => item.id !== designId));
            // An open workspace holds its copy until it has left the project.
            client.removeQueries({ queryKey: designKeys.one(designId), type: 'inactive' });
            void client.invalidateQueries({ queryKey: designKeys.list() });
        },
    });
}

/** Marks the design's cached copies stale after a run links or touches it. */
export function useRefreshDesign() {

    const client = useQueryClient();

    return (designId: string) => void client.invalidateQueries({ queryKey: designKeys.all, predicate: (query) => query.queryKey[1] === 'list' || query.queryKey[2] === designId });
}
