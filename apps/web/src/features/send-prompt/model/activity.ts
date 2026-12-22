import { ACTIVITY_MAX, type ActivityEntry } from '@repo/types';

// How a run's log reads in the panel. `recordActivity` in @repo/types decides what is
// in it; the rules here only join stored and live logs and arrange them for reading.

type Log = readonly ActivityEntry[];

/** Providers may prefix a tool's name with the server it came from. */
export function isTool(entry: Pick<ActivityEntry, 'tool'>, name: string) {

    return entry.tool === name || Boolean(entry.tool?.endsWith('__' + name));
}

/**
 * Joins the stored log with what the live stream saw. Every entry appears once, and a
 * step that ended on either side stays ended.
 */
export function mergeActivity(stored: Log | undefined, seen: Log | undefined): Log | undefined {

    if (!stored?.length) return seen ?? stored;

    if (!seen?.length || seen === stored) return stored;

    const live = new Map(seen.map((entry) => [entry.id, entry]));

    const merged = stored.map((entry) => {

        const other = live.get(entry.id);

        live.delete(entry.id);

        return entry.status === 'active' && other && other.status !== 'active' ? other : entry;
    });

    if (live.size === 0) return merged;

    return [...merged, ...live.values()].sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1)).slice(-ACTIVITY_MAX);
}

/** What one specialist did in the run. */
export interface MemberActivity {
    name: string;
    entries: ActivityEntry[];
    /** False from its closing line on; a message can call it back to work. */
    working: boolean;
}

export interface LogItem {
    key: string;
    /** The lead agent's entry; absent when specialists appear without a logged start. */
    entry?: ActivityEntry;
    /** The specialists that joined with this entry. */
    team: MemberActivity[];
}

const messaging = ['send_message', 'ask_teammate'];

/** Notes between agents are a conversation of their own, which the team panel shows; the log is the work. */
export function isWork(entry: ActivityEntry) {

    return entry.kind !== 'note' && (entry.status === 'error' || !messaging.some((name) => isTool(entry, name)));
}

/** The lead is waiting for others, so what they do is the news and its own line stays as it is. */
export function isWaiting(entries: Log) {

    return entries.some((entry) => !entry.actor && entry.status === 'active' && (isTool(entry, 'delegate') || isTool(entry, 'wait_for_team')));
}

// How a specialist's last stage reads (see the server's team).
const closing = /^(done|could not finish|ran out of time)\b/i;

/**
 * The lead's entries in order, with everything a specialist did under the step that
 * brought it in: parallel work reads as who did what rather than as one shuffled list.
 */
export function arrangeActivity(entries: Log): LogItem[] {

    const items: LogItem[] = [];

    const members = new Map<string, MemberActivity>();

    let start: LogItem | undefined;

    for (const entry of entries) {

        if (!isWork(entry)) continue;

        if (!entry.actor) {

            const item: LogItem = { key: entry.id, entry, team: [] };

            items.push(item);

            if (isTool(entry, 'delegate')) start = item;

            continue;
        }

        let member = members.get(entry.actor);

        if (!member) {

            if (!start) {

                start = { key: 'team-' + entry.id, team: [] };
                items.push(start);
            }

            member = { name: entry.actor, entries: [], working: true };
            members.set(entry.actor, member);
            start.team.push(member);
        }

        member.entries.push(entry);
        member.working = !(entry.kind === 'stage' && closing.test(entry.text));
    }

    return items;
}

/** What the collapsed log says about the run. The line it leaves at its end says how it ended, so it is not a step. */
export function summarizeActivity(entries: Log) {

    return {
        steps: entries.filter((entry) => isWork(entry) && !(entry.kind === 'stage' && entry.status === 'error')).length,
        specialists: new Set(entries.flatMap(({ actor }) => actor ?? [])).size,
    };
}

/** Seconds between two ISO times; undefined when either is missing. */
export function secondsBetween(from: string | undefined, to: string | undefined) {

    if (!from || !to) return undefined;

    const seconds = (Date.parse(to) - Date.parse(from)) / 1000;

    return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

/** "48 s", "4 min 32 s", "1 h 4 min". */
export function formatDuration(seconds: number) {

    const total = Math.round(seconds);

    if (total < 60) return total + ' s';

    const minutes = Math.floor(total / 60);

    if (minutes < 60) return minutes + ' min' + (total % 60 ? ' ' + (total % 60) + ' s' : '');

    return Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + (minutes % 60) + ' min' : '');
}
