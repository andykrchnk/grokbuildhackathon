import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

// Relative so node:test can load this module without the @/ alias.
import { AGENT_MODELS_KEY } from '../../../shared/api/queries.ts';
import { personalSettings } from '../../../shared/lib/personal-settings.ts';
import { loadModels } from '../api/agent.ts';

import { useTeamOffers } from './team-setup.ts';

const key = personalSettings.model;

const teamKey = personalSettings.team;

function read(name: string) {

    try {

        return localStorage.getItem(name) ?? undefined;
    } catch {

        return undefined;
    }
}

function write(name: string, value: string | undefined) {

    try {

        if (value) localStorage.setItem(name, value);
        else localStorage.removeItem(name);
    } catch {

        // Private mode or a full quota: the choice still applies for this visit.
    }
}

/** The model picked in the chat bar; undefined means the provider's default. */
export const useModelChoice = create<{ model?: string }>(() => ({ model: typeof localStorage === 'undefined' ? undefined : read(key) }));

export function chooseModel(model: string | undefined) {

    useModelChoice.setState({ model });
    write(key, model);
}

/** Whether every run brings in specialists. Off, the lead decides, and it mostly builds alone. */
export const useTeamChoice = create<{ team: boolean }>(() => ({ team: typeof localStorage !== 'undefined' && read(teamKey) === 'on' }));

export function chooseTeam(team: boolean) {

    useTeamChoice.setState({ team });
    write(teamKey, team ? 'on' : undefined);
}

/**
 * The models the design agent offers, default first, whether it can lead a team and whether a run reads messages while it works.
 * `provider` is what it runs on, `crew` what agents of a team can run on and `programs` how many of them fit on the server at once. A saved pick the server no longer offers is dropped.
 */
export function useAgentModels() {

    const query = useQuery({ queryKey: AGENT_MODELS_KEY, queryFn: loadModels, staleTime: Infinity, retry: false, refetchOnWindowFocus: false });

    const models = query.data?.models ?? [];

    const model = useModelChoice((state) => state.model);

    useEffect(() => {

        if (query.data && model && !query.data.models.some((option) => option.id === model)) chooseModel(undefined);
    }, [query.data, model]);

    useEffect(() => {

        if (!query.data) return;

        const { models, provider, crew } = query.data;

        useTeamOffers.setState({ offers: { models, provider, crew } });
    }, [query.data]);

    return {
        models,
        selected: models.find((option) => option.id === model) ?? models[0],
        provider: query.data?.provider,
        crew: query.data?.crew ?? [],
        programs: query.data?.programs,
        teams: query.data?.teams ?? false,
        additions: query.data?.additions ?? false,
    };
}
