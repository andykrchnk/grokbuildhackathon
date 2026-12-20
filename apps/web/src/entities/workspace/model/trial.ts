import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { TrialRecordingZod } from '@repo/types';
import { apiFetch } from '@/shared/api/http';

export function useTrial(id?: string) {

    return useQuery({
        queryKey: ['trial', id],
        enabled: Boolean(id),
        queryFn: async ({ signal }) => {

            const response = await apiFetch('/trpc/trial?input=' + encodeURIComponent(JSON.stringify({ id })), { signal, cache: 'no-store' });

            if (!response.ok) throw new Error('Could not load this trial. Check the link or open a local recording.');

            const result = z.object({ result: z.object({ data: TrialRecordingZod }) }).safeParse(await response.json());

            if (!result.success) throw new Error('The server returned an invalid recording.');

            return result.data.result.data;
        },
        retry: false,
        staleTime: Infinity,
        gcTime: 0,
    });
}
