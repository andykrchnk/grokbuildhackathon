import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Check, CircleAlert, CornerUpLeft, Square } from 'lucide-react';

import type { TeamMember } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { clockTime, groupNotes, memberColor, MemberMark, mentionFinder, type Identity, type identify, type Note, type NoteGroup, type Segment } from '@/entities/team';
import { focusCamera } from '@/features/control-camera';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';

// The pieces the team's list, conversation and map share: a note, a member's name and its state.

export type Who = ReturnType<typeof identify>;

/** Notes shown at first; a long run can have a hundred. */
const RECENT = 12;

// The cadence of the chat's other signs of life.
export const breathe = { duration: 1.5, ease: 'easeInOut' as const, repeat: Infinity };

export const caption = typeClass('caption');

export const semibold = { fontVariationSettings: fontWeights.semibold };

export const focusRing = 'outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)';

export const quietButton = cn('rounded-lg px-1.5 text-muted-foreground transition-colors duration-80 hover:bg-hover hover:text-foreground active:bg-active', focusRing, caption);

export const plural = (count: number, word: string) => count + ' ' + word + (count === 1 ? '' : 's');

/** A part named in a note or in a member's list; pressing it selects the part in the model. */
export function PartLink({ id, children }: { id: string; children: ReactNode }) {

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
export function Reader({ member }: { member: Identity }) {

    return (
        <span className="inline-flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="size-2 shrink-0 rounded-[2.5px]" style={{ backgroundColor: memberColor(member.position) }} />
            <span className="truncate">{member.name}</span>
        </span>
    );
}

/** Finds the parts of the open design in a note. */
export function useMentions() {

    const model = useAssembly((state) => state.model);

    return useMemo(() => mentionFinder(model?.assembly.groups.flatMap((group) => group.components) ?? []), [model]);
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

export const NoteBlock = memo(function NoteBlock({ group, who, start, find, onQuote, anchor }: NoteBlockProps) {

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

export function Conversation({ notes, due, who, start }: ConversationProps) {

    const id = useId();

    const reduced = useReducedMotion() ?? false;

    const find = useMentions();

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

export const states: Record<TeamMember['status'], string> = { working: 'Working', waiting: 'Waiting for an answer', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

/** A dot while a member is at it, a sign once it is not: the shape says it without the color. */
export function StatusSign({ status }: { status: TeamMember['status'] }) {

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
