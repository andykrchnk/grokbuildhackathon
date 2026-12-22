import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Check, ChevronRight, CircleAlert, CornerUpLeft, Square } from 'lucide-react';

import type { ActivityEntry, TeamMember } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import {
    answersDue,
    clockTime,
    groupNotes,
    identify,
    memberColor,
    MemberMark,
    mentionFinder,
    notesOf,
    roleLabels,
    spotlight,
    summarizeTeam,
    useSpotlight,
    waitsFor,
    type Identity,
    type Note,
    type NoteGroup,
    type Segment,
} from '@/entities/team';
import { focusCamera } from '@/features/control-camera';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';

// The agents that build one design together: who they are, what each does now, who waits
// for whom, and the notes they write to each other. While they work the notes run above
// the members, so the newest note and everyone's state stay in view at the end of the
// chat. Afterwards one line is left; opened again, it starts with who was there.

type Who = ReturnType<typeof identify>;

/** Notes shown at first; a long run can have a hundred. */
const RECENT = 12;

/** Parts named under a picked member before "more". */
const PARTS = 8;

// The cadence of the chat's other signs of life.
const breathe = { duration: 1.5, ease: 'easeInOut' as const, repeat: Infinity };

const caption = typeClass('caption');

const semibold = { fontVariationSettings: fontWeights.semibold };

const focusRing = 'outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)';

const quietButton = cn('rounded-lg px-1.5 text-muted-foreground transition-colors duration-80 hover:bg-hover hover:text-foreground active:bg-active', focusRing, caption);

const plural = (count: number, word: string) => count + ' ' + word + (count === 1 ? '' : 's');

/** A part named in a note or in a member's list; pressing it selects the part in the model. */
function PartLink({ id, children }: { id: string; children: ReactNode }) {

    const selected = useAssembly((state) => state.selected === id);

    return (
        <button
            type="button"
            aria-pressed={selected}
            title={selected ? undefined : 'Select this part'}
            onClick={() => useAssembly.getState().select(selected ? null : id)}
            onDoubleClick={() => {

                // The two clicks before this one picked the part and put it back.
                useAssembly.getState().select(id);
                focusCamera(id);
            }}
            className={cn(
                '-mx-0.5 inline rounded-sm px-0.5 text-left wrap-anywhere text-foreground underline decoration-muted-foreground decoration-dotted decoration-1 underline-offset-[3px] transition-colors duration-80 hover:decoration-solid',
                focusRing,
                selected && 'bg-fluid-accent/15 decoration-solid',
            )}
        >
            {children}
        </button>
    );
}

/** Another member inside a line: a swatch of its color, then its name. */
function Reader({ member }: { member: Identity }) {

    return (
        <span className="inline-flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="size-2 shrink-0 rounded-[2.5px]" style={{ backgroundColor: memberColor(member.position) }} />
            <span className="truncate">{member.name}</span>
        </span>
    );
}

interface NoteBlockProps {
    group: NoteGroup;
    who: Who;
    start: string;
    find: (text: string) => Segment[];
    /** Shows the note a quote stands for. */
    onQuote: (note: Note) => void;
    anchor: (id: string) => string;
}

const NoteBlock = memo(function NoteBlock({ group, who, start, find, onQuote, anchor }: NoteBlockProps) {

    const writer = who(group.from);

    const { quote } = group;

    return (
        <motion.li initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={spring.slow} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5">
            <MemberMark member={writer} />
            <div className="flex min-w-0 flex-col gap-0.5">
                <div className={cn('flex h-5 min-w-0 items-center gap-1.5 text-muted-foreground', caption)}>
                    <span className="max-w-[45%] shrink-0 truncate text-foreground" style={semibold}>
                        {writer.name}
                    </span>
                    <ArrowRight size={12} strokeWidth={1.75} aria-hidden className="shrink-0" />
                    <span className="sr-only">to</span>
                    {group.to ? <Reader member={who(group.to)} /> : <span className="truncate">everyone</span>}
                    <time dateTime={group.at} className="ml-auto shrink-0 pl-2 font-mono tabular-nums">
                        {clockTime(group.at, start)}
                    </time>
                </div>
                {quote && (
                    <button type="button" onClick={() => onQuote(quote)} className={cn('-mx-1.5 flex h-6 w-fit max-w-[calc(100%+0.75rem)] items-center gap-1.5', quietButton)}>
                        <CornerUpLeft size={12} strokeWidth={1.75} aria-hidden className="shrink-0" />
                        <span className="sr-only">In answer to {quote.from}: </span>
                        <span className="truncate">{quote.text}</span>
                    </button>
                )}
                {group.notes.map((note) => (
                    <p key={note.id} id={anchor(note.id)} className={cn('-mx-1.5 rounded-lg px-1.5 text-pretty wrap-anywhere text-foreground not-first:mt-0.5', typeClass('body'))}>
                        {find(note.text).map((segment, index) =>
                            typeof segment === 'string' ? (
                                segment
                            ) : (
                                <PartLink key={index} id={segment.id}>
                                    {segment.text}
                                </PartLink>
                            ),
                        )}
                    </p>
                ))}
            </div>
        </motion.li>
    );
});

/** Someone waits for this member's answer: its place in the conversation is already there. */
function AnswerDue({ member }: { member: Identity }) {

    const reduced = useReducedMotion() ?? false;

    return (
        <motion.li
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={spring.moderate}
            className="grid h-5 grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-x-2.5"
        >
            <MemberMark member={member} />
            <span className="flex items-center gap-1 text-muted-foreground">
                {[0, 1, 2].map((dot) => (
                    <motion.span
                        key={dot}
                        className="size-1 rounded-full bg-current"
                        initial={false}
                        animate={{ opacity: reduced ? 0.7 : [0.3, 1, 0.3] }}
                        transition={reduced ? spring.fast : { ...breathe, delay: dot * 0.18 }}
                    />
                ))}
            </span>
        </motion.li>
    );
}

interface ConversationProps {
    notes: readonly Note[];
    due: readonly string[];
    who: Who;
    start: string;
}

function Conversation({ notes, due, who, start }: ConversationProps) {

    const id = useId();

    const reduced = useReducedMotion() ?? false;

    const model = useAssembly((state) => state.model);

    const find = useMemo(() => mentionFinder(model?.assembly.groups.flatMap((group) => group.components) ?? []), [model]);

    const groups = useMemo(() => groupNotes(notes), [notes]);

    // Set once, so notes never leave the top while someone reads them.
    const [from, setFrom] = useState(() => Math.max(0, groups.length - RECENT));

    const target = useRef<string>(undefined);

    const earlier = groups.slice(0, from).reduce((count, group) => count + group.notes.length, 0);

    const actions = useMemo(() => {

        const anchor = (note: string) => id + note;

        const show = () => {

            const element = target.current === undefined ? null : document.getElementById(anchor(target.current));

            if (!element) return;

            target.current = undefined;
            element.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
            element.animate([{ backgroundColor: 'var(--active)' }, { backgroundColor: 'var(--active)', offset: 0.6 }, { backgroundColor: 'transparent' }], 1600);
        };

        const onQuote = (note: Note) => {

            target.current = note.id;
            show();

            // Not there yet: it is among the earlier notes, and the effect below finds it.
            if (target.current) setFrom(0);
        };

        return { anchor, show, onQuote };
    }, [id, reduced]);

    useLayoutEffect(() => actions.show(), [actions, from]);

    return (
        <ol aria-label="Notes between agents" className="flex flex-col gap-3">
            {earlier > 0 && (
                <li>
                    <button type="button" onClick={() => setFrom(0)} className={cn('ml-6 h-6', quietButton)}>
                        Show {plural(earlier, 'earlier note')}
                    </button>
                </li>
            )}
            <AnimatePresence initial={false}>
                {groups.slice(from).map((group) => (
                    <NoteBlock key={group.key} group={group} who={who} start={start} find={find} onQuote={actions.onQuote} anchor={actions.anchor} />
                ))}
                {due.map((name) => (
                    <AnswerDue key={'due-' + name} member={who(name)} />
                ))}
            </AnimatePresence>
        </ol>
    );
}

const states: Record<TeamMember['status'], string> = { working: 'Working', waiting: 'Waiting for an answer', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

/** A dot while a member is at it, a sign once it is not: the shape says it without the color. */
function StatusSign({ status }: { status: TeamMember['status'] }) {

    const reduced = useReducedMotion() ?? false;

    const pulsing = status === 'working' && !reduced;

    return (
        <span aria-hidden className="grid size-4 shrink-0 place-items-center text-muted-foreground">
            {status === 'done' ? (
                <Check size={14} strokeWidth={2} />
            ) : status === 'failed' ? (
                <CircleAlert size={14} strokeWidth={1.75} className="text-destructive" />
            ) : status === 'stopped' ? (
                <Square size={10} strokeWidth={2} />
            ) : (
                <motion.span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: status === 'waiting' ? '#f59e0b' : 'var(--fluid-accent)' }}
                    initial={false}
                    animate={{ opacity: pulsing ? [1, 0.35, 1] : 1 }}
                    transition={pulsing ? breathe : spring.moderate}
                />
            )}
        </span>
    );
}

/** What a member's line says after its name. */
function lineOf(member: TeamMember, notes: readonly Note[], who: Who, running: boolean): { key: string; content: ReactNode } {

    const { status, doing, task } = member;

    if (status === 'waiting') {

        const name = waitsFor(member, notes);

        return {
            key: 'waiting-' + (name ?? ''),
            content: name ? (
                <span className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0">Waiting for</span>
                    <Reader member={who(name)} />
                </span>
            ) : (
                states.waiting
            ),
        };
    }

    if (status === 'working') return { key: doing ?? task, content: doing ?? task };

    // A member that is done can still be woken by a note. After the run its task says more than "Done".
    if (status === 'done') return running ? { key: 'done', content: 'Done, on call' } : { key: task, content: task || states.done };

    return { key: status, content: states[status] + (task ? ': ' + task : '') };
}

interface MemberRowProps {
    member: TeamMember;
    identity: Identity;
    line: ReturnType<typeof lineOf>;
    picked: boolean;
    index: number;
    register: (index: number, element: HTMLElement | null) => void;
    onPick: () => void;
}

function MemberRow({ member, identity, line, picked, index, register, onPick }: MemberRowProps) {

    const ref = useRef<HTMLButtonElement>(null);

    useRegisterFluidHoverItem(register, index, ref);

    return (
        <li
            className="relative rounded-lg transition-colors duration-80"
            style={picked ? { backgroundColor: 'color-mix(in oklab, ' + memberColor(identity.position) + ' 14%, transparent)' } : undefined}
        >
            <button
                ref={ref}
                type="button"
                aria-expanded={picked}
                onClick={onPick}
                className={cn('grid h-7 w-full grid-cols-[1.25rem_minmax(0,1fr)_1rem] items-center gap-x-2.5 rounded-lg px-1.5 text-left', focusRing, caption)}
            >
                <MemberMark member={identity} />
                <span className="flex min-w-0 items-center gap-2">
                    <span className="max-w-[45%] shrink-0 truncate text-foreground" style={semibold}>
                        {identity.name}
                    </span>
                    {/* Picked, the row says who this is, and the lines below say what it does. */}
                    <motion.span
                        key={picked ? 'role' : line.key}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={spring.moderate}
                        className="min-w-0 truncate text-muted-foreground"
                    >
                        {picked ? roleLabels[member.role] : line.content}
                    </motion.span>
                </span>
                <StatusSign status={member.status} />
                <span className="sr-only">{states[member.status]}</span>
            </button>
            {picked && <MemberDetails member={member} line={line} />}
        </li>
    );
}

/** The whole task and the parts of the picked member, which the model outlines at the same time. */
function MemberDetails({ member, line }: Pick<MemberRowProps, 'member' | 'line'>) {

    const model = useAssembly((state) => state.model);

    const names = useMemo(() => new Map(model?.assembly.groups.flatMap((group) => group.components).map(({ id, name }) => [id, name])), [model]);

    const [all, setAll] = useState(false);

    const { task, status, parts } = member;

    const shown = all ? parts : parts.slice(0, PARTS);

    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} className={cn('flex flex-col gap-1.5 pr-1.5 pb-2 pl-9', caption)}>
            {task && <p className="text-pretty wrap-anywhere text-foreground">{task}</p>}
            {status === 'failed' || status === 'stopped' ? (
                <p className="text-muted-foreground">{states[status]}</p>
            ) : (
                line.key !== task && <div className="text-pretty wrap-anywhere text-muted-foreground">{line.content}</div>
            )}
            {parts.length > 0 ? (
                <ul aria-label="Parts" className="flex flex-wrap gap-x-3 gap-y-1">
                    {shown.map((part) => (
                        <li key={part} className="min-w-0 text-muted-foreground">
                            {names.has(part) ? <PartLink id={part}>{names.get(part)}</PartLink> : part}
                        </li>
                    ))}
                    {parts.length > shown.length && (
                        <li>
                            <button type="button" onClick={() => setAll(true)} className={cn('-mx-1.5', quietButton)}>
                                {parts.length - shown.length} more
                            </button>
                        </li>
                    )}
                </ul>
            ) : (
                <p className="text-muted-foreground">Has no parts of its own.</p>
            )}
        </motion.div>
    );
}

interface MembersProps {
    team: readonly TeamMember[];
    notes: readonly Note[];
    who: Who;
    running: boolean;
    panel: string;
}

function Members({ team, notes, who, running, panel }: MembersProps) {

    const ref = useRef<HTMLUListElement>(null);

    const hover = useFluidHover(ref, { gapClick: false });

    const picked = useSpotlight(({ member }) => (member?.panel === panel ? member.name : undefined));

    const member = team.find(({ name }) => name === picked);

    // A picked member that takes on another part outlines that one too.
    const parts = member ? [...member.parts, ...member.focus.filter((id) => !member.parts.includes(id))].join(' ') : undefined;

    useEffect(() => {

        if (picked !== undefined && parts !== undefined) spotlight({ panel, name: picked, position: who(picked).position, parts: parts ? parts.split(' ') : [] });
    }, [panel, picked, parts, who]);

    // The outline goes with the list it was picked in.
    useEffect(
        () => () => {

            if (useSpotlight.getState().member?.panel === panel) spotlight(null);
        },
        [panel],
    );

    return (
        <ul ref={ref} aria-label="Members" {...hover.handlers} className="relative -mx-1.5 flex flex-col">
            <FluidHoverHighlight hover={hover} className="rounded-lg" />
            {team.map((item, index) => (
                <MemberRow
                    key={item.name}
                    member={item}
                    identity={who(item.name)}
                    line={lineOf(item, notes, who, running)}
                    picked={item.name === picked}
                    index={index}
                    register={hover.registerItem}
                    onPick={() => spotlight(item.name === picked ? null : { panel, name: item.name, position: who(item.name).position, parts: [...item.parts, ...item.focus] })}
                />
            ))}
        </ul>
    );
}

export interface TeamPanelProps {
    /** Lead first. */
    team: readonly TeamMember[];
    activity: readonly ActivityEntry[];
    /** The run is live. */
    running: boolean;
}

export function TeamPanel({ team, activity, running }: TeamPanelProps) {

    // Open while the team works and closed after it, until the reader decides otherwise.
    const [choice, setChoice] = useState<boolean>();

    const open = choice ?? running;

    const panel = useId();

    const root = useRef<HTMLElement>(null);

    const who = useMemo(() => identify(team), [team]);

    const notes = useMemo(() => notesOf(activity), [activity]);

    const due = useMemo(() => (running ? answersDue(team, notes) : []), [running, team, notes]);

    // The chat keeps its end in view until the reader moves. Opening the panel by hand is
    // reading, so this moves by a pixel, the way the activity log does.
    useLayoutEffect(() => {

        const viewport = choice ? root.current?.closest('[role="region"]') : undefined;

        if (viewport) viewport.scrollTop += 1;
    }, [choice]);

    // One agent is not a team.
    if (team.length < 2) return null;

    const summary = summarizeTeam(team, running);

    const facts = ['Team of ' + team.length, running ? '' : notes.length > 0 ? plural(notes.length, 'note') : '', summary].filter(Boolean).join(' · ');

    const members = <Members team={team} notes={notes} who={who} running={running} panel={panel} />;

    const conversation = (notes.length > 0 || due.length > 0) && <Conversation notes={notes} due={due} who={who} start={activity[0]?.at ?? ''} />;

    const onKeyDown = (event: KeyboardEvent) => {

        // Escape lets go of the picked member first; the next one closes the conversation.
        if (event.key !== 'Escape' || useSpotlight.getState().member?.panel !== panel) return;

        event.preventDefault();
        spotlight(null);
    };

    return (
        <section ref={root} aria-label="Team" onKeyDown={onKeyDown} className="flex min-w-0 flex-col [--lh-body:20px] [--lh-caption:18px]">
            <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? panel : undefined}
                onClick={() => setChoice(!open)}
                className={cn('-mx-1.5 flex h-7 w-fit max-w-[calc(100%+0.75rem)] items-center gap-2', quietButton)}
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
                <span className="min-w-0 truncate">{facts}</span>
                {!open && (
                    <motion.span aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} className="flex shrink-0 gap-0.5">
                        {team.map(({ name }) => (
                            <MemberMark key={name} member={who(name)} size={16} />
                        ))}
                    </motion.span>
                )}
            </button>
            {/* Only changes of the whole team are read out; the notes would never stop. */}
            <span role="status" className="sr-only">
                {running ? 'Team: ' + summary : ''}
            </span>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div
                        key="team"
                        id={panel}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ height: 0, opacity: 0, transition: spring.moderate }}
                        transition={spring.moderate}
                        // Room for the rows' highlight, which reaches past the text on both sides.
                        className="-mx-1.5 overflow-clip px-1.5"
                    >
                        <div className="flex flex-col gap-2 pt-1.5 pb-1">
                            {!running && members}
                            {!running && conversation && <hr className="border-border" />}
                            {conversation}
                            {running && conversation && <hr className="border-border" />}
                            {running && members}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </section>
    );
}
