import { create } from 'zustand';

import { MAX_SPECIALISTS, TeamSetupZod, type AgentModel, type ProviderId, type SpecialistRole, type TeamAgent, type TeamProvider } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { personalSettings } from '../../../shared/lib/personal-settings.ts';

// The agents a person put in the team. Every run with the Team switch on works with exactly
// these; without any the lead chooses who joins.

const key = personalSettings.agents;

/** In the order in which they make the most of a small team: one who builds and one who judges come first. */
const suggestions: readonly (readonly [SpecialistRole, string])[] = [
    ['modeler', 'Builder'],
    ['reviewer', 'Reviewer'],
    ['mechanism', 'Mechanic'],
    ['tester', 'Tester'],
];

/** What this browser has kept. Anything that is no team, as from another version of the app, counts as none. */
export function parseAgents(kept: string | null | undefined): TeamAgent[] {

    try {

        return TeamSetupZod.safeParse(JSON.parse(kept ?? '')).data ?? [];
    } catch {

        return [];
    }
}

function read() {

    try {

        return parseAgents(localStorage.getItem(key));
    } catch {

        return [];
    }
}

/** What the lead and the agents of a team can run on, as the server said it last. */
export interface TeamOffers {
    /** The models of the lead, the default first. */
    models: readonly AgentModel[];
    /** The AI of the lead, where the server names it. */
    provider?: ProviderId;
    /** Every connected AI that can join a team, the one of the lead first. */
    crew: readonly TeamProvider[];
}

interface TeamSetupState {
    /** As the person saved them, also with an AI that is not connected now. */
    agents: readonly TeamAgent[];
    /** Undefined until the server has answered. */
    offers?: TeamOffers;
}

export const useTeamSetup = create<TeamSetupState>(() => ({ agents: read() }));

// Every tab works with the team that was saved last.
if (typeof window !== 'undefined')
    window.addEventListener('storage', (event) => {

        if (event.key === key || event.key === null) useTeamSetup.setState({ agents: read() });
    });

/** Keeps who is in the team; nobody means that the lead chooses. */
export function saveAgents(agents: readonly TeamAgent[]) {

    useTeamSetup.setState({ agents });

    try {

        if (agents.length) localStorage.setItem(key, JSON.stringify(agents));
        else localStorage.removeItem(key);
    } catch {

        // Private mode or a full quota: the team still applies for this visit.
    }
}

const isTaken = (name: string, others: readonly TeamAgent[]) => others.some((other) => other.name.trim().toLowerCase() === name.toLowerCase());

function freeName(role: SpecialistRole, others: readonly TeamAgent[]) {

    const base = suggestions.find(([known]) => known === role)![1];

    let name = base;

    for (let count = 2; isTaken(name, others); count++) name = base + ' ' + count;

    return name;
}

/** The next agent for a team: a role nobody has yet, or one more who builds. */
export function suggestAgent(agents: readonly TeamAgent[]): TeamAgent {

    const role = suggestions.find(([known]) => !agents.some((agent) => agent.role === known))?.[0] ?? 'modeler';

    return { name: freeName(role, agents), role };
}

/** Changes the role. A name that was only suggested goes with it, so that no tester is called Builder. */
export function withRole<Agent extends TeamAgent>(agent: Agent, role: SpecialistRole, others: readonly TeamAgent[]): Agent {

    const name = agent.name.trim();

    const isSuggested = !name || suggestions.some(([, base]) => name === base || (name.startsWith(base + ' ') && /^\d+$/.test(name.slice(base.length + 1))));

    return { ...agent, role, ...(isSuggested ? { name: freeName(role, others) } : {}) };
}

export interface AgentProblems {
    name?: string;
    note?: string;
}

/** The team as it can be kept, or what is wrong with each agent, in their order. */
export function checkAgents(agents: readonly TeamAgent[]): { ok: true; agents: TeamAgent[] } | { ok: false; problems: AgentProblems[] } {

    const result = TeamSetupZod.safeParse(
        agents.map(({ name, role, note, provider, model }) => ({ name, role, ...(note?.trim() ? { note } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {}) })),
    );

    if (result.success) return { ok: true, agents: result.data };

    const problems = agents.map((): AgentProblems => ({}));

    for (const { path, message } of result.error.issues) {

        const [index, field] = path;

        const problem = typeof index === 'number' ? problems[index] : undefined;

        // The first one is enough to act on.
        if (problem && (field === 'name' || field === 'note')) problem[field] ??= message;
    }

    return { ok: false, problems };
}

/** The agent as it can run now. */
function fit(agent: TeamAgent, { models, crew }: TeamOffers): TeamAgent {

    const { provider, model, ...rest } = agent;

    const offered = provider ? crew.find((ai) => ai.provider === provider)?.models : models;

    if (!offered) return rest;

    if (!model || offered.some((option) => option.id === model)) return agent;

    return provider ? { ...rest, provider } : rest;
}

/**
 * An agent whose AI is not connected any more runs like the lead. One whose model is gone gets the default of its AI,
 * or the model of the lead. Returns the same list when everything is there.
 */
export function keepOffered(agents: readonly TeamAgent[], offers: TeamOffers): readonly TeamAgent[] {

    const kept = agents.map((agent) => fit(agent, offers));

    return kept.some((agent, index) => agent !== agents[index]) ? kept : agents;
}

/** The team as it can run now. What was saved stays, so an AI that is connected again has its agents back. */
export function currentAgents(): readonly TeamAgent[] {

    const { agents, offers } = useTeamSetup.getState();

    return offers ? keepOffered(agents, offers) : agents;
}

/** Whether the team can take one more. */
export const hasRoom = (agents: readonly unknown[]) => agents.length < MAX_SPECIALISTS;
