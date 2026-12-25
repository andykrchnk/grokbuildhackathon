import { create } from 'zustand';

import { MAX_SPECIALISTS, TeamSetupZod, type AgentModel, type SpecialistRole, type TeamAgent } from '@repo/types';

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

interface TeamSetupState {
    /** As the person saved them, also with a model that only another provider has. */
    agents: readonly TeamAgent[];
    /** What the connected provider offers, once that is known. */
    models?: readonly AgentModel[];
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

    const result = TeamSetupZod.safeParse(agents.map(({ name, role, note, model }) => ({ name, role, ...(note?.trim() ? { note } : {}), ...(model ? { model } : {}) })));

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

/** Gives agents whose model the provider no longer has the model of the lead. Returns the same list when all are there. */
export function keepOffered(agents: readonly TeamAgent[], models: readonly AgentModel[]): readonly TeamAgent[] {

    const isGone = ({ model }: TeamAgent) => model !== undefined && !models.some((option) => option.id === model);

    if (!agents.some(isGone)) return agents;

    return agents.map((agent) => {

        if (!isGone(agent)) return agent;

        const { model: _model, ...rest } = agent;

        return rest;
    });
}

/** The team as the connected provider can run it. What was saved stays, so the models are back with their provider. */
export function currentAgents(): readonly TeamAgent[] {

    const { agents, models } = useTeamSetup.getState();

    return models ? keepOffered(agents, models) : agents;
}

/** Whether the team can take one more. */
export const hasRoom = (agents: readonly unknown[]) => agents.length < MAX_SPECIALISTS;
