import { useState } from 'react';
import { mutationOptions, queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { TeamSetupZod, type TeamAgent } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { personalSettings } from '../../../shared/lib/personal-settings.ts';
import { loadTeam, saveTeam } from '../api/agent.ts';

import { chooseTeam } from './models.ts';

// The team a person put together. The server keeps it with the account, so it is there after
// signing in again and in every browser.

const key = personalSettings.agents;

/** The team that an earlier version of the app kept in this browser. Anything that is no team counts as none. */
function readKept(): TeamAgent[] {

    try {

        return TeamSetupZod.safeParse(JSON.parse(localStorage.getItem(key) ?? '')).data ?? [];
    } catch {

        return [];
    }
}

function forgetKept() {

    try {

        localStorage.removeItem(key);
    } catch {

        // Without storage nothing was kept.
    }
}

/** The team on the server. Where none was ever saved, the one in this browser moves there. */
async function openTeam(): Promise<readonly TeamAgent[]> {

    const { agents } = await loadTeam();

    const kept = agents ? [] : readKept();

    if (kept.length) {

        try {

            await saveTeam(kept);
        } catch {

            // It works from here as well, and moves the next time.
            return kept;
        }
    }

    forgetKept();

    return agents ?? kept;
}

export const teamQuery = queryOptions({
    queryKey: ['team'],
    queryFn: openTeam,
    // Another tab or device may have saved a new one by the time somebody comes back to this page.
    staleTime: 10_000,
    retry: 1,
    // A message waits for the answer, so without a network this has to fail instead of waiting for one.
    networkMode: 'always',
});

/** Who is in the team. Undefined until the server has answered. */
export function useTeam() {

    return useQuery(teamQuery);
}

/** Whether the team that is here was read after `since`. One from before may miss what another device saved. */
export const isCurrentTeam = (team: { data?: readonly TeamAgent[]; dataUpdatedAt: number }, since: number) => team.data !== undefined && team.dataUpdatedAt >= since;

/** The team for whoever opens it to change it. Saving replaces all of it, so that has to wait until `isCurrent`. */
export function useTeamToEdit() {

    const [openedAt] = useState(() => Date.now());

    const team = useQuery({ ...teamQuery, refetchOnMount: 'always' });

    return { ...team, isCurrent: isCurrentTeam(team, openedAt) };
}

/** The team as it is on the server now, which another device may have changed. */
export const latestTeam = (client: QueryClient) => client.fetchQuery({ ...teamQuery, staleTime: 0 });

export const teamSaving = (client: QueryClient) =>
    mutationOptions({
        networkMode: 'always',
        mutationFn: (agents: readonly TeamAgent[]) => saveTeam(agents),
        onSuccess: async (agents) => {

            // An answer that is still under way may be from before.
            await client.cancelQueries({ queryKey: teamQuery.queryKey });
            client.setQueryData(teamQuery.queryKey, agents);
            forgetKept();

            // Whoever puts a team together wants to see it work.
            if (agents.length) chooseTeam(true);
        },
    });

/** Keeps who is in the team; nobody means that the lead chooses. */
export function useSaveTeam() {

    return useMutation(teamSaving(useQueryClient()));
}
