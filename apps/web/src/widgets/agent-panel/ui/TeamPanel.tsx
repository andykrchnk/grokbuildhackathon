import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight } from 'lucide-react';

import type { ActivityEntry, TeamMember } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import {
    answersDue,
    chooseTeamView,
    identify,
    memberColor,
    MemberMark,
    notesOf,
    roleLabels,
    runsOnLine,
    spotlight,
    summarizeTeam,
    useSpotlight,
    useTeamView,
    waitsFor,
    type Identity,
    type Note,
    type TeamView,
} from '@/entities/team';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Tabs, TabsItem, TabsPanel } from '@/shared/ui/tabs';

import { TeamMap } from './TeamMap';
import { caption, Conversation, focusRing, PartLink, plural, quietButton, Reader, semibold, states, StatusSign, type Who } from './TeamNotes';

// The agents that build one design together: who they are, what each does now, who waits
// for whom, and the notes they write to each other. While they work the notes run above
// the members, so the newest note and everyone's state stay in view at the end of the
// chat. Afterwards one line is left; opened again, it starts with who was there.

/** Parts named under a picked member before "more". */
const PARTS = 8;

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
                    {/* In a narrower list the line of what it does needs all the room, and the opened member still says it. */}
                    {member.runsOn && <span className="ml-auto hidden max-w-24 shrink-0 truncate text-muted-foreground @[400px]:block">{member.runsOn.name}</span>}
                </span>
                <StatusSign status={member.status} />
                <span className="sr-only">{states[member.status]}</span>
            </button>
            {picked && <MemberDetails member={member} line={line} />}
        </li>
    );
}

/** The whole task, the AI in a mixed team and the parts of the picked member, which the model outlines at the same time. */
function MemberDetails({ member, line }: Pick<MemberRowProps, 'member' | 'line'>) {

    const model = useAssembly((state) => state.model);

    const names = useMemo(() => new Map(model?.assembly.groups.flatMap((group) => group.components).map(({ id, name }) => [id, name])), [model]);

    const [all, setAll] = useState(false);

    const { task, status, parts } = member;

    const runsOn = runsOnLine(member);

    const shown = all ? parts : parts.slice(0, PARTS);

    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} className={cn('flex flex-col gap-1.5 pr-1.5 pb-2 pl-9', caption)}>
            {task && <p className="text-pretty wrap-anywhere text-foreground">{task}</p>}
            {status === 'failed' || status === 'stopped' ? (
                <p className="text-muted-foreground">{states[status]}</p>
            ) : (
                line.key !== task && <div className="text-pretty wrap-anywhere text-muted-foreground">{line.content}</div>
            )}
            {runsOn && <p className="text-pretty wrap-anywhere text-muted-foreground">{runsOn}</p>}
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
        <ul ref={ref} aria-label="Members" {...hover.handlers} className="@container relative -mx-1.5 flex flex-col">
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

const views: readonly TeamView[] = ['notes', 'map'];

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

    const view = useTeamView((state) => state.view);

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

    const start = activity[0]?.at ?? '';

    const conversation =
        view === 'map' ? (
            <TeamMap team={team} notes={notes} who={who} start={start} running={running} panel={panel} />
        ) : (
            (notes.length > 0 || due.length > 0) && <Conversation notes={notes} due={due} who={who} start={start} />
        );

    const onKeyDown = (event: KeyboardEvent) => {

        // Escape lets go of the picked member first; the next one closes the conversation.
        if (event.key !== 'Escape' || useSpotlight.getState().member?.panel !== panel) return;

        event.preventDefault();
        spotlight(null);
    };

    return (
        <section ref={root} aria-label="Team" onKeyDown={onKeyDown} className="flex min-w-0 flex-col [--lh-body:20px] [--lh-caption:18px]">
            <div className="flex min-w-0 items-center justify-between gap-2">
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
                {open && (
                    <Tabs
                        size="compact"
                        idPrefix={panel}
                        selectedIndex={views.indexOf(view)}
                        onSelect={(index) => chooseTeamView(views[index]!)}
                        aria-label="How the team's notes are shown"
                        className="shrink-0"
                    >
                        <TabsItem index={0} label="Notes" />
                        <TabsItem index={1} label="Map" />
                    </Tabs>
                )}
            </div>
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
                            {conversation && (
                                <TabsPanel index={views.indexOf(view)} selectedIndex={views.indexOf(view)} idPrefix={panel}>
                                    {conversation}
                                </TabsPanel>
                            )}
                            {running && conversation && <hr className="border-border" />}
                            {running && members}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </section>
    );
}
