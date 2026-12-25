import { LEAD, type TeamMember, type TeamRole } from '@repo/types';

// Who is who. A member keeps one color from its first note to the end of the run: in the
// panel, in the log and on the model.

interface Shade {
    light: string;
    dark: string;
}

// The lead takes the ink of the page, like the reply it writes. The specialists' hues
// stay clear of the selection blue, of steel, brass and bronze parts, and of each other,
// also for color-blind readers; the first three, which can work at the same time, are the
// furthest apart. Light fills carry white ink, dark ones near-black (see identity.test.ts).
const lead: Shade = { light: '#18191b', dark: '#ecedef' };

const specialists: readonly Shade[] = [
    { light: '#138282', dark: '#63e6cf' },
    { light: '#c5510b', dark: '#ef7745' },
    { light: '#7238b0', dark: '#bd96ff' },
    { light: '#517e01', dark: '#baf55d' },
    { light: '#ac056b', dark: '#f164af' },
    { light: '#6f570b', dark: '#e4b500' },
];

const ink: Shade = { light: '#ffffff', dark: '#101114' };

// Someone the team list does not name: no hue, so it is never mistaken for a member.
const stranger: Shade = { light: '#5f636b', dark: '#969aa3' };

export interface Identity {
    name: string;
    role?: TeamRole;
    /** 0 for the lead, then the specialists in the order they joined; -1 when the team does not list the name. */
    position: number;
}

/** Finds a member by the name in a note or a step; no name means the lead. */
export function identify(team: readonly TeamMember[]) {

    const known = new Map<string, Identity>([[LEAD, { name: LEAD, role: 'lead', position: 0 }]]);

    let next = 1;

    for (const { name, role } of team) known.set(name, { name, role, position: role === 'lead' ? 0 : next++ });

    return (name: string = LEAD): Identity => known.get(name) ?? { name, position: -1 };
}

/** The two theme colors of a position; past the sixth specialist the hues repeat. */
export function memberShade(position: number): Shade {

    if (position < 0) return stranger;

    return position === 0 ? lead : specialists[(position - 1) % specialists.length]!;
}

/** The member's fill as a CSS color that follows the theme. */
export function memberColor(position: number) {

    const { light, dark } = memberShade(position);

    return 'light-dark(' + light + ', ' + dark + ')';
}

/** What is legible on any member's fill. */
export const memberInk = 'light-dark(' + ink.light + ', ' + ink.dark + ')';

export const memberInkShade = ink;

export const roleLabels: Record<TeamRole, string> = { lead: 'Lead', modeler: 'Modeler', mechanism: 'Mechanism', tester: 'Tester', reviewer: 'Reviewer' };

/** The AI that does a member's work, in one line. Undefined in a team that runs on one AI alone. */
export function runsOnLine({ runsOn }: Pick<TeamMember, 'runsOn'>) {

    return runsOn && 'Runs on ' + runsOn.name + (runsOn.model ? ', ' + runsOn.model : '');
}
