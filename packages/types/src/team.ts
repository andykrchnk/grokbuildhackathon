import { z } from 'zod';

import { IdentifierZod } from './common.ts';

import type { ExperimentEvent } from './events.ts';

// The agents of one run that build a design together. The lead starts the others, everyone
// writes to everyone, and a member that is done stays on call until the lead ends the run.

/** Name of the agent the user talks to, in teams and in notes. */
export const LEAD = 'Lead';

export const TeamRoleZod = z.enum(['lead', 'modeler', 'mechanism', 'tester', 'reviewer']);
export type TeamRole = z.infer<typeof TeamRoleZod>;

export const TeamMemberZod = z.object({
    /** Unique in the team; events and notes refer to it. */
    name: z.string().min(1).max(40),
    role: TeamRoleZod,
    /** What it was asked to do, in one line. */
    task: z.string().max(400),
    /** `waiting` needs an answer from another member; `done` can be woken by a message. */
    status: z.enum(['working', 'waiting', 'done', 'failed', 'stopped']),
    /** The parts it is responsible for. */
    parts: z.array(IdentifierZod).max(60),
    /** The parts it is changing or looking at right now. */
    focus: z.array(IdentifierZod).max(12),
    /** What it is doing right now, in one line. */
    doing: z.string().max(200).optional(),
    /** The member whose answer it waits for. */
    waitingFor: z.string().max(40).optional(),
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
