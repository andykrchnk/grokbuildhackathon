import { z } from 'zod';

import { AgentModelZod, IdentifierZod, ModelIdZod } from './common.ts';
import { ProviderIdZod } from './connection.ts';

import type { ExperimentEvent } from './events.ts';

// The agents of one run that build a design together. The lead starts the others, everyone
// writes to everyone, and a member that is done stays on call until the lead ends the run.

/** Name of the agent the user talks to, in teams and in notes. */
export const LEAD = 'Lead';

export const TeamRoleZod = z.enum(['lead', 'modeler', 'mechanism', 'tester', 'reviewer']);
export type TeamRole = z.infer<typeof TeamRoleZod>;

/** What an agent can do that the lead brings in. */
export const SpecialistRoleZod = TeamRoleZod.exclude(['lead']);
export type SpecialistRole = z.infer<typeof SpecialistRoleZod>;

/** Agents beside the lead in one run, which bounds its bill. */
export const MAX_SPECIALISTS = 6;

/** Agents beside the lead that work at the same time. More of them mostly wait for each other's changes to the same two files. */
export const MAX_WORKING = 3;

/** What a member does that was called back and finds no room on the server yet. */
export const WAITS_FOR_PLACE = 'Waiting for a place';

/** Letters in what the user tells one agent of the team. */
export const AGENT_NOTE_MAX = 600;

/** An agent that the user put in the team. The messages are for the person who fills in the form. */
export const TeamAgentZod = z.strictObject({
    /** The other agents write to it by this name. */
    name: z
        .string()
        .trim()
        .min(1, 'Give this agent a name.')
        .max(40, 'Use at most 40 characters.')
        .regex(/^[^"\p{Cc}]*$/u, 'Leave out quotation marks and line breaks.'),
    role: SpecialistRoleZod,
    /** What the user wants from it in every design. It never widens what its role may do. */
    note: z
        .string()
        .trim()
        .max(AGENT_NOTE_MAX, 'Use at most ' + AGENT_NOTE_MAX + ' characters.')
        .optional(),
    /** The connected AI it runs on; absent means the one of the lead. */
    provider: ProviderIdZod.optional(),
    /** One of the models of that AI; absent means its default, and the model of the lead for an agent on the AI of the lead. */
    model: ModelIdZod.optional(),
});
export type TeamAgent = z.infer<typeof TeamAgentZod>;

/** The agents the user chose instead of leaving that to the lead. */
export const TeamSetupZod = z
    .array(TeamAgentZod)
    .max(MAX_SPECIALISTS, 'A team has at most ' + MAX_SPECIALISTS + ' agents beside the lead.')
    .superRefine((agents, context) => {

        const taken = new Set([LEAD.toLowerCase()]);

        for (const [index, { name }] of agents.entries()) {

            const key = name.toLowerCase();

            if (key && taken.has(key)) context.addIssue({ code: 'custom', path: [index, 'name'], message: 'Another agent has this name.' });
            taken.add(key);
        }
    });

/** The team that a person keeps for all their projects. */
export const SavedTeamZod = z.object({
    /** Absent as long as none was ever saved. An empty one was: it leaves to the lead who joins. */
    agents: TeamSetupZod.optional(),
});
export type SavedTeam = z.infer<typeof SavedTeamZod>;

export const SaveTeamInputZod = z.object({ agents: TeamSetupZod });
export type SaveTeamInput = z.infer<typeof SaveTeamInputZod>;

/** An AI that agents of a team can run on. */
export const TeamProviderZod = z.object({
    provider: ProviderIdZod,
    name: z.string().min(1).max(40),
    /** What its agents can use, the default first; empty when it offers no choice. */
    models: z.array(AgentModelZod),
    /** Each of its agents is a program on the server, which has room for only a few of them. */
    program: z.literal(true).optional(),
});
export type TeamProvider = z.infer<typeof TeamProviderZod>;

export const TeamMemberZod = z.object({
    /** Unique in the team; events and notes refer to it. */
    name: z.string().min(1).max(40),
    role: TeamRoleZod,
    /** What it was asked to do, in one line. */
    task: z.string().max(400),
    /** `waiting` needs an answer from another member or a place on the server; `done` can be woken by a message. */
    status: z.enum(['working', 'waiting', 'done', 'failed', 'stopped']),
    /** The parts it is responsible for. */
    parts: z.array(IdentifierZod).max(60),
    /** The parts it is changing or looking at right now. */
    focus: z.array(IdentifierZod).max(12),
    /** What it is doing right now, in one line. */
    doing: z.string().max(200).optional(),
    /** The member whose answer it waits for. */
    waitingFor: z.string().max(40).optional(),
    /** The AI that does its work, in words for people. Absent in a team that runs on one AI alone. */
    runsOn: z.object({ name: z.string().min(1).max(40), model: z.string().max(80).optional() }).optional(),
});
export type TeamMember = z.infer<typeof TeamMemberZod>;

/** The team after its run ended. Members that were still busy get `status`. */
export function endTeam(members: readonly TeamMember[], status: 'done' | 'stopped'): TeamMember[] {

    return members.map(({ doing: _doing, waitingFor: _waitingFor, ...member }) => ({
        ...member,
        focus: [],
        status: member.status === 'working' || member.status === 'waiting' ? status : member.status,
    }));
}

/** Applies one run event to the team. Returns the same array when the event does not concern it. */
export function recordTeam(members: readonly TeamMember[], event: ExperimentEvent): readonly TeamMember[] {

    switch (event.type) {
        case 'agent.team':
            return event.members;
        case 'agent.completed':
        case 'agent.failed':
        case 'agent.cancelled': {

            return members.length ? endTeam(members, event.type === 'agent.completed' ? 'done' : 'stopped') : members;
        }

        default:
            return members;
    }
}
