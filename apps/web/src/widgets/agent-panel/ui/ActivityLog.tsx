import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
    BookOpen,
    Box,
    ChevronRight,
    CircleAlert,
    Eye,
    FileText,
    Globe,
    MessageSquare,
    Pencil,
    Play,
    Ruler,
    ScanSearch,
    Search,
    Terminal,
    Users,
    Weight,
    Wrench,
    type LucideIcon,
} from 'lucide-react';

import type { ActivityEntry, TeamMember } from '@repo/types';
import { identify, memberColor, MemberMark, type Identity } from '@/entities/team';
import { arrangeActivity, formatDuration, isWork, secondsBetween, summarizeActivity, type ChatTurn, type LogItem, type MemberActivity } from '@/features/send-prompt';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';

import { describeTool } from '../lib/tools';

// What a run did, step by step. While it works, the newest steps and the current one stay
// in view at a fixed height; one line above them opens the whole log. Afterwards only that
// line is left, so the reply stays the main thing. Rows are plain elements without
// observers of their own: a log can hold 400 of them.

const toolIcons: Record<string, LucideIcon> = {
    Read: FileText,
    read_file: FileText,
    Write: Pencil,
    write: Pencil,
    Edit: Pencil,
    search_replace: Pencil,
    edit_file: Pencil,
    write_file: Pencil,
    apply_patch: Pencil,
    Glob: Search,
    Grep: Search,
    Search: Search,
    Bash: Terminal,
    shell: Terminal,
    view_image: Eye,
    apply_edits: Box,
    check_design: Box,
    run_simulation: Play,
    set_environment: Globe,
    view_design: Eye,
    measure_design: Ruler,
    stress_test: Weight,
    cad_reference: BookOpen,
    show_parts: ScanSearch,
    delegate: Users,
    wait_for_team: Users,
    send_message: MessageSquare,
    ask_teammate: MessageSquare,
};

function toolIcon(tool = '') {

    return toolIcons[tool] ?? toolIcons[tool.split('__').at(-1) ?? ''] ?? Wrench;
}

function Dot({ color, className }: { color: string; className?: string }) {

    return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', className)} style={{ backgroundColor: color }} />;
}

/** A specialist's color, square like its mark; round dots stand for states. */
function Chip({ color, className }: { color: string; className?: string }) {

    return <Dot color={color} className={cn('size-2 rounded-[3px]', className)} />;
}

const row = 'grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2';

const time = cn('shrink-0 text-right font-mono text-muted-foreground tabular-nums', typeClass('caption'));

/** Seconds counting up as m:ss. */
function Clock({ since }: { since: number }) {

    const [now, setNow] = useState(Date.now);

    useEffect(() => {

        const timer = setInterval(() => setNow(Date.now()), 1000);

        return () => clearInterval(timer);
    }, []);

    const seconds = Math.max(0, Math.floor((now - since) / 1000));

    return <>{Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')}</>;
}

/** How long a step took, when it was long enough to notice. */
function took(entry: ActivityEntry) {

    const seconds = secondsBetween(entry.at, entry.endedAt);

    return seconds !== undefined && seconds >= 1 ? formatDuration(seconds) : undefined;
}

interface EntryProps {
    entry: ActivityEntry;
    live: boolean;
    /** Cut to one line, for the list that must keep its height. */
    oneLine?: boolean;
    /** Who did it, when the row stands among other agents' rows. */
    member?: Identity;
}

// Tools and stages are what happened, so they take the foreground; thoughts recede to a
// dot and muted text between them.
const Entry = memo(function Entry({ entry, live, oneLine, member }: EntryProps) {

    const failed = entry.status === 'error';

    const thought = entry.kind === 'thought';

    const Icon = failed ? CircleAlert : entry.kind === 'tool' ? toolIcon(entry.tool) : undefined;

    const duration = took(entry);

    return (
        <>
            <span className="grid h-(--lh-caption) place-items-center text-muted-foreground">
                {Icon ? (
                    <Icon size={14} strokeWidth={1.5} aria-hidden className={cn(failed && 'text-destructive')} />
                ) : (
                    <Dot color="currentColor" className={thought ? 'size-1' : 'size-1.5'} />
                )}
            </span>
            <span className={cn('min-w-0', typeClass('caption'), oneLine ? 'truncate' : 'wrap-anywhere', thought ? 'text-muted-foreground' : 'text-foreground')}>
                {member && (
                    <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
                        <Chip color={memberColor(member.position)} className="mr-1.5 inline-block align-middle" />
                        {member.name}{' '}
                    </span>
                )}
                {failed && entry.kind === 'tool' && <span className="sr-only">Failed: </span>}
                {entry.tool === entry.text ? describeTool(entry.text).label : entry.text}
                {entry.detail && <span className="text-muted-foreground"> · {entry.detail}</span>}
            </span>
            {live && entry.status === 'active' ? (
                <span className={time}>
                    <Clock since={Date.parse(entry.at)} />
                </span>
            ) : (
                duration && <span className={time}>{duration}</span>
            )}
        </>
    );
});

const plural = (count: number, word: string) => count + ' ' + word + (count === 1 ? '' : 's');

function memberTime({ entries, working }: MemberActivity, live: boolean): ReactNode {

    const start = entries[0]?.at;

    if (live && working && start) return <Clock since={Date.parse(start)} />;

    const seconds = secondsBetween(start, entries.at(-1)?.endedAt ?? entries.at(-1)?.at);

    return seconds ? formatDuration(seconds) : undefined;
}

type Who = ReturnType<typeof identify>;

// Everything one specialist did, under its mark and name.
function MemberLog({ member, who, live }: { member: MemberActivity; who: Who; live: boolean }) {

    return (
        <li className="flex flex-col gap-1">
            <div className={cn(row, 'items-center')}>
                <MemberMark member={who(member.name)} size={16} />
                <span className={cn('min-w-0 truncate text-foreground', typeClass('caption'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                    {member.name}
                </span>
                <span className={time}>{memberTime(member, live)}</span>
            </div>
            <ol aria-label={member.name} className="relative flex flex-col gap-1 pl-6 before:absolute before:top-0 before:bottom-1 before:left-2 before:w-px before:bg-border">
                {member.entries.map((entry) => (
                    <li key={entry.id} className={row}>
                        <Entry entry={entry} live={live} />
                    </li>
                ))}
            </ol>
        </li>
    );
}

function FullLog({ items, who, live }: { items: LogItem[]; who: Who; live: boolean }) {

    return (
        <ol className="flex flex-col gap-1">
            {items.map(({ key, entry, team }) => (
                <li key={key} className="flex flex-col gap-1.5">
                    {entry && (
                        <div className={row}>
                            <Entry entry={entry} live={live} />
                        </div>
                    )}
                    {team.length > 0 && (
                        <ul aria-label="Specialists" className="mb-1.5 flex flex-col gap-2 pl-6">
                            {team.map((member) => (
                                <MemberLog key={member.name} member={member} who={who} live={live} />
                            ))}
                        </ul>
                    )}
                </li>
            ))}
        </ol>
    );
}

/** What a live run is doing right now. */
export interface Activity {
    text: string;
    /** When this step began. */
    since?: number;
    /** When the run began. */
    startedAt?: number;
}

/** Newest steps shown while a run works; the rest is one press away. */
const RECENT = 4;

/** Beside a team panel, which shows what everyone does, the log needs less room. */
const RECENT_WITH_TEAM = 2;

const endings: Partial<Record<NonNullable<ChatTurn['status']>, string>> = { failed: 'Failed after', cancelled: 'Stopped after' };

const quietButton =
    'rounded-lg px-1.5 text-muted-foreground outline-none transition-colors duration-80 hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) active:bg-active';

const nobody: readonly TeamMember[] = [];

interface ActivityLogProps {
    entries: readonly ActivityEntry[];
    /** Who the specialists are, for their marks and colors. */
    team?: readonly TeamMember[];
    /** Set while the run is live. */
    activity?: Activity;
    status?: ChatTurn['status'];
    startedAt?: string;
    finishedAt?: string;
}

export function ActivityLog({ entries, team = nobody, activity, status, startedAt, finishedAt }: ActivityLogProps) {

    const live = activity !== undefined;

    const [open, setOpen] = useState(false);

    const root = useRef<HTMLDivElement>(null);

    const id = useId();

    const items = useMemo(() => arrangeActivity(entries), [entries]);

    const who = useMemo(() => identify(team), [team]);

    const { steps, specialists } = useMemo(() => summarizeActivity(entries), [entries]);

    const members = items.flatMap((item) => item.team);

    // The team panel under the log names the specialists; replies from before it say how many there were.
    const hasPanel = team.length > 1;

    // The lead's current step has a line of its own; it joins the list when it is done.
    const isCurrent = (entry: ActivityEntry | undefined) => live && entry !== undefined && !entry.actor && entry.status === 'active';

    const recent = live ? entries.filter((entry) => isWork(entry) && !isCurrent(entry)).slice(hasPanel ? -RECENT_WITH_TEAM : -RECENT) : [];

    // Opened at the end of the conversation, the log would push itself out of view: the
    // scroller keeps the end in sight until the reader moves, so this moves by a pixel.
    useLayoutEffect(() => {

        const viewport = open ? root.current?.closest('[role="region"]') : undefined;

        if (viewport) viewport.scrollTop += 1;
    }, [open]);

    const seconds = secondsBetween(startedAt ?? entries[0]?.at, finishedAt ?? entries.at(-1)?.endedAt ?? entries.at(-1)?.at);

    const close = () => {

        setOpen(false);

        const toggle = root.current?.querySelector('button');

        toggle?.focus({ preventScroll: true });
        toggle?.scrollIntoView({ block: 'nearest' });
    };

    if (entries.length === 0 && !live) return null;

    return (
        <div ref={root} className="flex min-w-0 flex-col [--lh-caption:18px]">
            {(steps > 0 || !live) && (
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? id : undefined}
                    onClick={() => setOpen(!open)}
                    className={cn('-mx-1.5 flex h-7 w-fit max-w-[calc(100%+0.75rem)] items-center gap-2', quietButton, typeClass('caption'))}
                >
                    <motion.span
                        aria-hidden
                        initial={false}
                        animate={{ rotate: open ? 90 : 0 }}
                        transition={open ? spring.moderate : spring.moderate.exit}
                        className="grid size-4 shrink-0 place-items-center"
                    >
                        <ChevronRight size={14} strokeWidth={1.5} />
                    </motion.span>
                    <span className="min-w-0 truncate">
                        {live ? 'Working' : ((status && endings[status]) ?? 'Worked for') + ' ' + formatDuration(seconds ?? 0)}
                        {live && activity.startedAt !== undefined && (
                            // Ticks every second, which a screen reader must not follow.
                            <span aria-hidden className="font-mono tabular-nums">
                                {' '}
                                <Clock since={activity.startedAt} />
                            </span>
                        )}
                        {' · ' + plural(steps, 'step') + (specialists > 0 && !hasPanel ? ' · ' + plural(specialists, 'specialist') : '')}
                    </span>
                    {specialists > 0 && !hasPanel && (
                        <span aria-hidden className="flex shrink-0 items-center gap-1">
                            {members.map(({ name }) => (
                                <Chip key={name} color={memberColor(who(name).position)} />
                            ))}
                        </span>
                    )}
                </button>
            )}
            {open && (
                <motion.div id={id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} className="pt-1 pb-1.5">
                    <FullLog who={who} items={items.filter((item) => item.team.length > 0 || !isCurrent(item.entry))} live={live} />
                    {items.length > 12 && !live && (
                        <button type="button" onClick={close} className={cn('mt-1.5 ml-4.5 h-7', quietButton, typeClass('caption'))}>
                            Hide steps
                        </button>
                    )}
                </motion.div>
            )}
            <AnimatePresence initial={false}>
                {live && !open && recent.length > 0 && (
                    // One line each, so the block stops growing once it is full and the panel holds still.
                    <motion.ol
                        key="recent"
                        exit={{ height: 0, opacity: 0, transition: spring.moderate }}
                        aria-label="Latest steps"
                        className="flex flex-col gap-1 overflow-hidden py-1"
                    >
                        {recent.map((entry) => (
                            <motion.li key={entry.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.slow} className={row}>
                                <Entry entry={entry} live oneLine member={entry.actor ? who(entry.actor) : undefined} />
                            </motion.li>
                        ))}
                    </motion.ol>
                )}
            </AnimatePresence>
            {live && (
                <div className={cn(row, 'min-w-0 items-baseline')}>
                    <Dot color="var(--fluid-accent)" className="self-center justify-self-center" />
                    <span className={cn('shimmer-text min-w-0 truncate', typeClass('caption'))}>{activity.text}</span>
                    {activity.since !== undefined && (
                        <span aria-hidden className={time}>
                            <Clock since={activity.since} />
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
