import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Play, Square, X } from 'lucide-react';

import type { TeamMember } from '@repo/types';
import {
    beatsOf,
    curve,
    flightsSince,
    groupNotes,
    linksOf,
    MemberMark,
    memberColor,
    pairKey,
    placeCounts,
    placeMembers,
    spotlight,
    useSpotlight,
    type Beat,
    type Flight,
    type Note,
    type Point,
} from '@/entities/team';
import { Tool } from '@/shared/components/tool';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';

import { caption, Conversation, focusRing, NoteBlock, plural, Reader, semibold, states, StatusSign, useMentions, type Who } from './TeamNotes';

// Who writes to whom. The members stand on a ring; every note crosses the line between its
// writer and its reader, live while they work and again from the start afterwards.

const CHIP = 28;

/** The most that is on its way at once; a busy moment stays readable. */
const TRAFFIC = 12;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

interface Moving extends Flight {
    key: string;
    seconds: number;
}

const beatText: Record<Exclude<Beat['kind'], 'note'>, string> = { tasks: 'Lead hands out the work.', reports: 'Everyone who is done reports back to Lead.' };

export interface TeamMapProps {
    /** Lead first. */
    team: readonly TeamMember[];
    notes: readonly Note[];
    who: Who;
    start: string;
    running: boolean;
    /** The panel it is in, for the member picked there. */
    panel: string;
}

export function TeamMap({ team, notes, who, start, running, panel }: TeamMapProps) {

    const reduced = useReducedMotion() ?? false;

    const box = useRef<HTMLDivElement>(null);

    const chips = useRef(new Map<string, HTMLElement>());

    const [width, setWidth] = useState(0);

    /** The pair whose notes are open. */
    const [pair, setPair] = useState<string>();

    /** The step the exchange is at while it plays again. */
    const [step, setStep] = useState<number>();

    const [moving, setMoving] = useState<readonly Moving[]>([]);

    const find = useMentions();

    const picked = useSpotlight(({ member }) => (member?.panel === panel ? member.name : undefined));

    useLayoutEffect(() => {

        const element = box.current;

        if (!element) return;

        const observer = new ResizeObserver(() => setWidth(element.clientWidth));

        setWidth(element.clientWidth);
        observer.observe(element);

        return () => observer.disconnect();
    }, []);

    const send = useCallback(
        (flights: readonly Flight[], seconds: number) => {

            if (!flights.length) return;

            // Without motion the receivers light up, which says the same.
            if (reduced) {

                for (const { to } of flights) flash(chips.current.get(to));

                return;
            }

            setMoving((now) => [...now, ...flights.map((flight) => ({ ...flight, seconds, key: crypto.randomUUID() }))].slice(-TRAFFIC));
        },
        [reduced],
    );

    const known = useRef<{ team: readonly TeamMember[]; notes: readonly Note[] }>(undefined);

    useEffect(() => {

        const before = known.current;

        known.current = { team, notes };

        // What was there when the map opened is no news.
        if (before && running) send(flightsSince(before, team, notes), 1);
    }, [notes, running, send, team]);

    const beats = useMemo(() => beatsOf(team, notes), [team, notes]);

    // Time to read a note, less when there are many.
    const pace = clamp(40 / beats.length, 0.7, 2.6);

    const beat = step === undefined ? undefined : beats[step];

    useEffect(() => {

        if (step === undefined) return;

        const current = beats[step];

        if (!current) {

            setStep(undefined);

            return;
        }

        send(current.flights, Math.min(1, pace * 0.8));

        const timer = setTimeout(() => setStep(step + 1), pace * 1000);

        return () => clearTimeout(timer);
    }, [beats, pace, send, step]);

    const height = team.length < 3 ? 104 : 208;

    // Neighbors at the foot of the ring stand next to each other, closer the more there are.
    const chip = Math.min(128, Math.floor(width * (team.length > 6 ? 0.3 : 0.37)));

    const members = team.map(({ name }) => name).join('\n');

    const places = useMemo(() => {

        const spots = placeMembers(members.split('\n'), { width: Math.max(0, width - chip), height: height - CHIP });

        return new Map([...spots].map(([name, { x, y }]) => [name, { x: x + chip / 2, y: y + CHIP / 2 }]));
    }, [chip, height, members, width]);

    const center = useMemo(() => ({ x: width / 2, y: height / 2 }), [height, width]);

    const draw = useCallback(
        (read: readonly Note[]) => linksOf(team, read).map((link) => ({ ...link, ...curve(places.get(link.ends[0]) ?? center, places.get(link.ends[1]) ?? center, center) })),
        [center, places, team],
    );

    const all = useMemo(() => draw(notes), [draw, notes]);

    // While it plays, the lines and their counts grow with it, each in its final place.
    const links = useMemo(() => (step === undefined ? all : draw(beats.slice(0, step + 1).flatMap(({ note }) => (note ? [note] : [])))), [all, beats, draw, step]);

    const counts = useMemo(() => placeCounts(all), [all]);

    const shown = beat ? beat.note : notes.at(-1);

    const between = pair === undefined || beat ? undefined : links.find(({ key }) => key === pair);

    const current = shown?.to === undefined ? undefined : pairKey(shown.from, shown.to);

    const open = (key: string | undefined) => {

        setStep(undefined);
        setPair(key);
    };

    return (
        <div className="flex flex-col gap-2">
            <div ref={box} role="group" aria-label="Who writes to whom" className="relative" style={{ height }}>
                {width > 0 && (
                    <>
                        <svg aria-hidden width={width} height={height} className="absolute inset-0 overflow-visible text-foreground">
                            {links.map(({ key, ends, count, open: waiting, path }) => {

                                const lit = between ? key === between.key : key === current && (running || beat !== undefined);

                                // A picked member keeps its own lines; the others step back.
                                const aside = between ? !lit : picked !== undefined && !ends.includes(picked);

                                return (
                                    <g key={key} fill="none" stroke="currentColor" strokeLinecap="round">
                                        <motion.path
                                            d={path}
                                            initial={{ opacity: 0 }}
                                            animate={{ opacity: aside ? 0.08 : lit ? 0.7 : count ? 0.32 : 0.14, strokeWidth: count ? 1.25 + Math.min(count, 8) * 0.25 : 1 }}
                                            transition={spring.slow}
                                        />
                                        {running && waiting && (
                                            <motion.path
                                                d={path}
                                                strokeWidth={2}
                                                strokeDasharray="2 7"
                                                opacity={0.7}
                                                initial={false}
                                                animate={reduced ? { strokeDashoffset: 0 } : { strokeDashoffset: [0, -18] }}
                                                transition={reduced ? spring.fast : { duration: 1.5, ease: 'linear', repeat: Infinity }}
                                            />
                                        )}
                                    </g>
                                );
                            })}
                        </svg>
                        {links.map(({ key, ends, count }) => {

                            const place = count > 0 ? counts.get(key) : undefined;

                            if (!place) return null;

                            return (
                                <button
                                    key={key}
                                    type="button"
                                    aria-pressed={between?.key === key}
                                    aria-label={ends.join(' and ') + ': ' + plural(count, 'note')}
                                    title="Read their notes"
                                    onClick={() => open(pair === key ? undefined : key)}
                                    className={cn(
                                        'absolute grid h-5 min-w-5 -translate-1/2 place-items-center rounded-full border border-border bg-surface-3 px-1 font-mono text-foreground tabular-nums transition-colors duration-80 before:absolute before:-inset-1 pointer-coarse:before:-inset-3 hover:bg-active',
                                        focusRing,
                                        caption,
                                        between?.key === key && 'border-foreground/60',
                                    )}
                                    style={{ left: place.x, top: place.y }}
                                >
                                    {count}
                                </button>
                            );
                        })}
                        {team.map((member) => (
                            <MemberChip
                                key={member.name}
                                member={member}
                                who={who}
                                place={places.get(member.name) ?? center}
                                width={chip}
                                picked={picked === member.name}
                                onPick={() =>
                                    spotlight(
                                        picked === member.name
                                            ? null
                                            : { panel, name: member.name, position: who(member.name).position, parts: [...member.parts, ...member.focus] },
                                    )
                                }
                                register={(element) => {

                                    if (element) chips.current.set(member.name, element);
                                    else chips.current.delete(member.name);
                                }}
                            />
                        ))}
                        {moving.map(({ key, from, to, seconds }) => {

                            const [a, b] = [places.get(from), places.get(to)];

                            if (!a || !b) return null;

                            return (
                                <motion.span
                                    key={key}
                                    aria-hidden
                                    className="pointer-events-none absolute top-0 left-0"
                                    style={{ offsetPath: 'path("' + curve(a, b, center).path + '")', offsetRotate: '0deg' }}
                                    initial={{ offsetDistance: '0%', opacity: 0, scale: 0.6 }}
                                    animate={{ offsetDistance: '100%', opacity: [0, 1, 1, 0], scale: [0.6, 1, 1, 0.6] }}
                                    transition={{
                                        duration: seconds,
                                        ease: [0.45, 0, 0.2, 1],
                                        opacity: { duration: seconds, times: [0, 0.15, 0.85, 1] },
                                        scale: { duration: seconds, times: [0, 0.15, 0.85, 1] },
                                    }}
                                    onAnimationComplete={() => {

                                        flash(chips.current.get(to));
                                        setMoving((now) => now.filter((item) => item.key !== key));
                                    }}
                                >
                                    <MemberMark member={who(from)} size={20} />
                                </motion.span>
                            );
                        })}
                    </>
                )}
            </div>
            {between ? (
                <div className="flex flex-col gap-2">
                    <div className={cn('flex h-7 items-center gap-1.5 text-muted-foreground', caption)}>
                        <Reader member={who(between.ends[0])} />
                        <span>and</span>
                        <Reader member={who(between.ends[1])} />
                        <Tool label="Close these notes" size="icon-compact" className="ml-auto" onClick={() => open(undefined)}>
                            <X />
                        </Tool>
                    </div>
                    <Conversation
                        key={between.key}
                        notes={notes.filter(({ from, to }) => to !== undefined && pairKey(from, to) === between.key)}
                        due={[]}
                        who={who}
                        start={start}
                    />
                </div>
            ) : (
                <>
                    <div className={cn('flex h-7 items-center justify-between gap-2 text-muted-foreground', caption)}>
                        <span className="min-w-0 truncate">
                            {beat ? (
                                <span className="font-mono tabular-nums">
                                    {step! + 1} of {beats.length}
                                </span>
                            ) : notes.length > 0 ? (
                                'Press a number to read the notes'
                            ) : (
                                'The lines show who got work from Lead'
                            )}
                        </span>
                        {!running && (
                            <Button variant="ghost" size="compact" leadingIcon={beat ? Square : Play} onClick={() => setStep(beat ? undefined : 0)}>
                                {beat ? 'Stop' : 'Replay'}
                            </Button>
                        )}
                    </div>
                    {/* One height for every note, so nothing below moves while the exchange goes on. */}
                    {(beat || shown) && (
                        <div className="h-26 overflow-hidden">
                            {shown ? (
                                <ol aria-label="Newest note" className="[&_p]:line-clamp-3">
                                    <NoteBlock
                                        key={shown.id}
                                        group={groupNotes([shown])[0]!}
                                        who={who}
                                        start={start}
                                        find={find}
                                        onQuote={(note) => note.to !== undefined && open(pairKey(note.from, note.to))}
                                        anchor={(id) => panel + 'map' + id}
                                    />
                                </ol>
                            ) : (
                                beat && beat.kind !== 'note' && <p className="text-muted-foreground">{beatText[beat.kind]}</p>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

/** Says "arrived" on the receiver's chip. */
function flash(element: HTMLElement | undefined) {

    element?.animate([{ backgroundColor: 'var(--active)' }, { backgroundColor: 'var(--active)', offset: 0.4 }, {}], 700);
}

interface MemberChipProps {
    member: TeamMember;
    who: Who;
    place: Point;
    width: number;
    picked: boolean;
    onPick: () => void;
    register: (element: HTMLElement | null) => void;
}

function MemberChip({ member, who, place, width, picked, onPick, register }: MemberChipProps) {

    const identity = who(member.name);

    return (
        <motion.button
            ref={register}
            type="button"
            aria-pressed={picked}
            title={member.doing ?? member.task}
            onClick={onPick}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={spring.slow}
            className={cn('absolute flex h-7 items-center gap-1.5 rounded-lg border border-border bg-surface-3 pr-1.5 pl-1 text-foreground', focusRing, caption)}
            style={{
                left: place.x,
                top: place.y,
                x: '-50%',
                y: '-50%',
                maxWidth: width,
                ...(picked ? { backgroundImage: 'linear-gradient(color-mix(in oklab, ' + memberColor(identity.position) + ' 18%, transparent) 0 0)' } : {}),
            }}
        >
            <MemberMark member={identity} />
            <span className="min-w-0 truncate" style={semibold}>
                {member.name}
            </span>
            <StatusSign status={member.status} />
            <span className="sr-only">{states[member.status]}</span>
        </motion.button>
    );
}
