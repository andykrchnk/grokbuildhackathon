import { LEAD, type ActivityEntry, type TeamMember } from '@repo/types';

// The notes agents write to each other, read as a conversation.

export interface Note {
    id: string;
    at: string;
    from: string;
    /** Absent when it is for the whole team. */
    to?: string;
    text: string;
    /** The question this note answers. */
    answers?: Note;
}

export interface NoteGroup {
    key: string;
    from: string;
    to?: string;
    at: string;
    notes: Note[];
    /** What the group answers, when other notes came in between. */
    quote?: Note;
}

/** Notes to the same reader within this time stand under one name. */
const TOGETHER = 2 * 60000;

/** The conversation in a run's log. A note answers the last open one its reader sent to its writer. */
export function notesOf(activity: readonly ActivityEntry[]): Note[] {

    const notes: Note[] = [];

    const open = new Map<string, Note>();

    for (const { id, at, kind, text, actor, to } of activity) {

        if (kind !== 'note') continue;

        const from = actor ?? LEAD;

        const answers = to === undefined ? undefined : open.get(to + '\n' + from);

        const note: Note = { id, at, from, text, ...(to === undefined ? {} : { to }), ...(answers ? { answers } : {}) };

        if (to !== undefined) {

            open.delete(to + '\n' + from);
            open.set(from + '\n' + to, note);
        }

        notes.push(note);
    }

    return notes;
}

/** Puts notes that belong together under one heading, and quotes what an answer refers to when it is not the note right above. */
export function groupNotes(notes: readonly Note[]): NoteGroup[] {

    const groups: NoteGroup[] = [];

    for (const [index, note] of notes.entries()) {

        const last = groups.at(-1);

        const quote = note.answers && note.answers !== notes[index - 1] ? note.answers : undefined;

        const together = last && last.from === note.from && last.to === note.to && !quote && Date.parse(note.at) - Date.parse(last.notes.at(-1)!.at) <= TOGETHER;

        if (together) last.notes.push(note);
        else groups.push({ key: note.id, from: note.from, at: note.at, notes: [note], ...(note.to === undefined ? {} : { to: note.to }), ...(quote ? { quote } : {}) });
    }

    return groups;
}

/**
 * Whose answer a member waits for. The team says so itself; replies stored before it did
 * leave it to the last note the member wrote to someone who has not written back.
 */
export function waitsFor(member: TeamMember, notes: readonly Note[]): string | undefined {

    if (member.status !== 'waiting') return undefined;

    if (member.waitingFor) return member.waitingFor;

    const asked = notes.findLastIndex(({ from, to }) => from === member.name && to !== undefined);

    const reader = notes[asked]?.to;

    return notes.slice(asked + 1).some(({ from, to }) => from === reader && to === member.name) ? undefined : reader;
}

/** The members someone waits for, in team order: their answers come next. */
export function answersDue(team: readonly TeamMember[], notes: readonly Note[]): string[] {

    const asked = new Set(team.map((member) => waitsFor(member, notes)));

    return team.map(({ name }) => name).filter((name) => asked.has(name));
}

const words: Record<TeamMember['status'], string> = { working: 'working', waiting: 'waiting', done: 'done', failed: 'failed', stopped: 'stopped' };

/** The team at a glance: "2 working, 1 waiting". A settled team only names what did not go well. */
export function summarizeTeam(team: readonly TeamMember[], running: boolean): string {

    const statuses: TeamMember['status'][] = running ? ['working', 'waiting', 'done', 'failed', 'stopped'] : ['failed', 'stopped'];

    return statuses
        .map((status) => ({ status, count: team.filter((member) => member.status === status).length }))
        .filter(({ count }) => count > 0)
        .map(({ status, count }) => count + ' ' + words[status])
        .join(', ');
}

/** m:ss from the start of the run; hours only when there are any. */
export function clockTime(at: string, start: string) {

    const seconds = Math.max(0, Math.floor((Date.parse(at) - Date.parse(start)) / 1000)) || 0;

    const hours = Math.floor(seconds / 3600);

    const minutes = Math.floor(seconds / 60) % 60;

    const pad = (value: number) => String(value).padStart(2, '0');

    return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60);
}
