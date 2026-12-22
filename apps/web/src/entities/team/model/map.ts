import { LEAD, type TeamMember } from '@repo/types';

import { waitsFor, type Note } from './notes.ts';

// The team as a map: who stands where, who writes to whom, and the exchange as steps that
// can be played again. Pure geometry and counting; the panel draws it.

export interface Point {
    x: number;
    y: number;
}

/** The members on a ring with the first one on top. On a ring no line between two runs through a third. */
export function placeMembers(names: readonly string[], { width, height }: { width: number; height: number }): Map<string, Point> {

    if (names.length < 3) return new Map(names.map((name, index) => [name, { x: names.length === 1 ? width / 2 : index * width, y: height / 2 }]));

    const ring = names.map((_, index) => {

        const angle = -Math.PI / 2 + (index * 2 * Math.PI) / names.length;

        return { x: Math.cos(angle), y: Math.sin(angle) };
    });

    const reach = Math.max(...ring.map(({ x }) => Math.abs(x)));

    const lowest = Math.max(...ring.map(({ y }) => y));

    // Stretched to the edges of the box, whatever the number of members.
    return new Map(ring.map(({ x, y }, index) => [names[index]!, { x: (width / 2) * (1 + x / reach), y: (height * (y + 1)) / (lowest + 1) }]));
}

/** A line between two members, bent a little towards the middle so that neighbors do not draw the ring. */
export function curve(from: Point, to: Point, center: Point) {

    const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };

    const bend = { x: middle.x + (center.x - middle.x) * 0.3, y: middle.y + (center.y - middle.y) * 0.3 };

    const round = (value: number) => Math.round(value * 10) / 10;

    const write = ({ x, y }: Point) => round(x) + ' ' + round(y);

    return {
        path: 'M ' + write(from) + ' Q ' + write(bend) + ' ' + write(to),
        at: (t: number): Point => ({
            x: (1 - t) ** 2 * from.x + 2 * t * (1 - t) * bend.x + t ** 2 * to.x,
            y: (1 - t) ** 2 * from.y + 2 * t * (1 - t) * bend.y + t ** 2 * to.y,
        }),
    };
}

/** Names a pair the same way in both directions. */
export const pairKey = (a: string, b: string) => [a, b].sort().join('\n');

export interface Link {
    key: string;
    /** In team order. */
    ends: [string, string];
    /** Notes the two sent each other. */
    count: number;
    /** One of the two waits for the other's answer. */
    open: boolean;
}

/** Whom a note reaches: its reader, or everyone else. */
function readersOf({ from, to }: Note, team: readonly TeamMember[]) {

    return to === undefined ? team.map(({ name }) => name).filter((name) => name !== from) : [to];
}

/** The lines of the map: the lead gave every specialist its work, the others appear with their first note. Notes to everyone belong to no pair. */
export function linksOf(team: readonly TeamMember[], notes: readonly Note[]): Link[] {

    const order = new Map(team.map(({ name }, index) => [name, index]));

    const links = new Map<string, Link>();

    const link = (a: string, b: string) => {

        // A note can name someone the team no longer lists.
        if (a === b || !order.has(a) || !order.has(b)) return undefined;

        const key = pairKey(a, b);

        const known = links.get(key) ?? { key, ends: order.get(a)! < order.get(b)! ? [a, b] : [b, a], count: 0, open: false };

        links.set(key, known);

        return known;
    };

    for (const { name } of team) link(LEAD, name);

    for (const { from, to } of notes) {

        const known = to === undefined ? undefined : link(from, to);

        if (known) known.count++;
    }

    for (const member of team) {

        const name = waitsFor(member, notes);

        const known = name === undefined ? undefined : link(member.name, name);

        if (known) known.open = true;
    }

    return [...links.values()];
}

/** Where on their lines the counts stand: away from each other and from where lines cross, so that each belongs to one line. */
export function placeCounts(lines: readonly { key: string; count: number; at: (t: number) => Point }[], apart = 24): Map<string, Point> {

    const places = new Map<string, Point>();

    const steps = Array.from({ length: 21 }, (_, index) => index / 20);

    const traces = new Map(lines.map(({ key, at }) => [key, steps.map(at)]));

    for (const { key, count, at } of lines) {

        if (!count) continue;

        const taken = [...places.values(), ...lines.filter((line) => line.key !== key).flatMap((line) => traces.get(line.key)!)];

        const room = (point: Point) => Math.min(...taken.map((other) => Math.hypot(other.x - point.x, other.y - point.y)));

        const spots = [0.5, 0.36, 0.64, 0.3, 0.7].map(at);

        places.set(key, spots.find((spot) => room(spot) >= apart) ?? spots.reduce((best, spot) => (room(spot) > room(best) ? spot : best)));
    }

    return places;
}

/** Something that goes from one member to another. */
export interface Flight {
    from: string;
    to: string;
}

export interface Beat {
    kind: 'tasks' | 'note' | 'reports';
    flights: Flight[];
    note?: Note;
}

/** The whole exchange in order: the lead hands out the work, the notes, and the reports of those who finished. */
export function beatsOf(team: readonly TeamMember[], notes: readonly Note[]): Beat[] {

    const specialists = team.filter(({ role }) => role !== 'lead');

    const reports = specialists.filter(({ status }) => status === 'done').map(({ name }) => ({ from: name, to: LEAD }));

    return [
        { kind: 'tasks' as const, flights: specialists.map(({ name }) => ({ from: LEAD, to: name })) },
        ...notes.map((note) => ({ kind: 'note' as const, note, flights: readersOf(note, team).map((to) => ({ from: note.from, to })) })),
        { kind: 'reports' as const, flights: reports },
    ].filter(({ flights }) => flights.length > 0);
}

/** What has gone between the members since the last look: tasks of those who joined, notes, and reports of those who finished. */
export function flightsSince(before: { team: readonly TeamMember[]; notes: readonly Note[] }, team: readonly TeamMember[], notes: readonly Note[]): Flight[] {

    const known = new Map(before.team.map(({ name, status }) => [name, status]));

    const read = new Set(before.notes.map(({ id }) => id));

    const specialists = team.filter(({ role }) => role !== 'lead');

    return [
        ...specialists.filter(({ name }) => !known.has(name)).map(({ name }) => ({ from: LEAD, to: name })),
        ...notes.filter(({ id }) => !read.has(id)).flatMap((note) => readersOf(note, team).map((to) => ({ from: note.from, to }))),
        ...specialists.filter(({ name, status }) => status === 'done' && known.has(name) && known.get(name) !== 'done').map(({ name }) => ({ from: name, to: LEAD })),
    ];
}
