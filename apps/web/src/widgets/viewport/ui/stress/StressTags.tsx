import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDownToLine, ArrowUpRight, Lock, MoveDown, MoveHorizontal, MoveUp, RotateCw, type LucideIcon } from 'lucide-react';

import { showSafety, type StressTest, type Vector3 } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { hoverMark, isOutdated, marksOf, readStress, show, sizeOf, useStress, useStressHover, waysOf, type StressMark, type StressOutcome } from '@/entities/stress';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';

import { ink } from '../../lib/stress/look';
import { useTestedPart } from '../../lib/stress/stage';
import { PEAK, probe, tags, type Tag } from '../../lib/stress/tags';

type StressState = ReturnType<typeof useStress.getState>;

const icons: Record<StressMark['kind'], LucideIcon> = {
    force: ArrowUpRight,
    spot: ArrowUpRight,
    pressure: ArrowDownToLine,
    torque: RotateCw,
    fixed: Lock,
    slides: MoveHorizontal,
    rests: ArrowDownToLine,
};

/** A push that goes mostly up or down says so. `up` is where that is for the part, which may stand turned in the design. */
function iconOf({ kind, push }: StressMark, up: Vector3 | undefined) {

    if (!push || !up || (kind !== 'force' && kind !== 'spot')) return icons[kind];

    const rise = (push.x * up.x + push.y * up.y + push.z * up.z) / Math.hypot(push.x, push.y, push.z);

    return rise < -0.8 ? MoveDown : rise > 0.8 ? MoveUp : icons[kind];
}

/** Text that follows the load slider without a render. */
function Live({ read, className }: { read: (state: StressState) => string; className?: string }) {

    const ref = useRef<HTMLSpanElement>(null);

    useLayoutEffect(() => {

        const write = () => {

            const text = read(useStress.getState());

            if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
        };

        write();

        return useStress.subscribe(write);
    }, [read]);

    return <span ref={ref} className={className} />;
}

const measureClass = 'font-mono tabular-nums tracking-tight whitespace-nowrap';

/** A tag with its line, hidden until the canvas has found a place for it. */
function Callout({ id, marks, color, small, children }: { id: string; marks: readonly string[]; color: string; small: boolean; children: ReactNode }) {

    const root = useRef<HTMLDivElement>(null);

    const label = useRef<HTMLDivElement>(null);

    const halo = useRef<SVGPathElement>(null);

    const line = useRef<SVGPathElement>(null);

    const dot = useRef<SVGCircleElement>(null);

    useLayoutEffect(() => {

        if (!root.current || !label.current || !halo.current || !line.current || !dot.current) return;

        const tag: Tag = {
            root: root.current,
            label: label.current,
            lines: [halo.current, line.current],
            dot: dot.current,
            marks,
            size: { width: 0, height: 0 },
            point: { x: 0, y: 0 },
            free: 0,
        };

        tags.set(id, tag);

        return () => {

            if (tags.get(id) === tag) tags.delete(id);
        };
    }, [id, marks]);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: spring.moderate.exit }}
            transition={spring.moderate}
            // On a small screen only the highest stress and the picked mark have room.
            className={cn('absolute inset-0', !small && 'hidden @min-[960px]:block')}
        >
            <div ref={root} style={{ opacity: 0 }} className="group/tag absolute inset-0 transition-opacity duration-160">
                <svg aria-hidden className="absolute inset-0 size-full overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round">
                    <path ref={halo} stroke="var(--stage)" strokeWidth={3.5} opacity={0.55} />
                    <path ref={line} stroke="var(--foreground)" strokeWidth={1} opacity={0.6} className="group-data-behind/tag:[stroke-dasharray:3_4]" />
                    <circle ref={dot} r={id === PEAK ? 4 : 2.5} fill={color} stroke={id === PEAK ? 'var(--foreground)' : 'var(--stage)'} strokeWidth={id === PEAK ? 1.5 : 1} />
                </svg>
                <div
                    ref={label}
                    className={cn(
                        'glass glass-dense pointer-events-auto absolute top-0 left-0 z-10 flex h-6 w-max items-center rounded-lg text-foreground shadow-surface-4 will-change-transform',
                        typeClass('caption'),
                    )}
                >
                    {children}
                </div>
            </div>
        </motion.div>
    );
}

/** One mark in its tag: what it is as an icon, how strong it is, and its name under the pointer or once it is picked. */
function MarkButton({ mark, icon: Icon, load, picked, alone }: { mark: StressMark; icon: LucideIcon; load?: StressTest['loads'][number]; picked: boolean; alone: boolean }) {

    const isHold = mark.type === 'hold';

    const hovered = useStressHover((state) => state.mark === mark.id);

    const size = useCallback(({ units, times }: StressState) => (load ? sizeOf(load, units, times) : ''), [load]);

    const open = picked || hovered || isHold;

    return (
        <button
            type="button"
            aria-label={mark.label + (mark.size ? ', ' + mark.size : '')}
            aria-pressed={picked}
            onClick={() => useStress.getState().set({ picked: mark.id })}
            onPointerEnter={() => hoverMark(mark.id)}
            onPointerLeave={() => hoverMark(null)}
            onFocus={() => hoverMark(mark.id)}
            onBlur={() => hoverMark(null)}
            className={cn(
                'h-6 cursor-pointer items-center rounded-lg pr-2 pl-1 transition-[background-color,box-shadow] duration-80 outline-offset-1',
                // The other marks on the same spot wait for a wider screen.
                picked || alone ? 'flex' : 'hidden @min-[960px]:flex',
                !alone && 'not-last:pr-1.5',
                picked
                    ? 'bg-[color-mix(in_oklab,var(--fluid-accent)_18%,transparent)] shadow-[inset_0_0_0_1.5px_var(--fluid-accent)]'
                    : 'hover:bg-(--hover) focus-visible:bg-(--hover)',
            )}
        >
            <span className="mr-1.5 grid size-4 shrink-0 place-items-center rounded-[5px]" style={{ backgroundColor: isHold ? ink.hold : ink.load, color: ink.halo }}>
                <Icon size={11} strokeWidth={2.4} style={{ strokeWidth: 2.4 }} />
            </span>
            {load && <Live read={size} className={measureClass} />}
            <span
                className={cn(
                    'grid transition-[grid-template-columns,opacity] duration-160 ease-out motion-reduce:transition-none',
                    open ? 'grid-cols-[1fr] opacity-100' : 'grid-cols-[0fr] opacity-0',
                )}
            >
                <span className="min-w-0 overflow-hidden">
                    <span className={cn('block max-w-52 truncate whitespace-nowrap', load && 'pl-1.5 text-muted-foreground')}>{mark.label}</span>
                </span>
            </span>
        </button>
    );
}

/** Loads at one place share a tag, so nine loads on four wheels stay readable. */
function groupMarks(marks: readonly StressMark[]) {

    const groups = new Map<string, StressMark[]>();

    for (const mark of marks) {

        const key = mark.type + ' ' + [mark.at.x, mark.at.y, mark.at.z].map((value) => value.toFixed(1)).join(' ');

        groups.set(key, [...(groups.get(key) ?? []), mark]);
    }

    return [...groups].map(([key, group]) => ({ key, group, ids: group.map(({ id }) => id) }));
}

function useGroups() {

    const draft = useStress((state) => state.draft);

    const units = useStress((state) => state.units);

    return useMemo(() => (draft ? groupMarks(marksOf(draft, null, units)) : []), [draft, units]);
}

/** Status hues only as a dot, the same as in the panel. */
const stateColors: Record<StressOutcome, string> = { pass: '#22c55e', rough: '#f59e0b', fail: '#ef4444' };

function PeakTag() {

    const color = useStress(({ run, draft, times }) =>
        run && draft ? stateColors[readStress({ ...draft, figures: run.report.figures }, Math.max(times, 1e-6)).outcome] : 'transparent',
    );

    const stress = useCallback(({ run, times, units }: StressState) => (run ? show('stress', run.report.figures.peakMPa * times, units) : ''), []);

    const safety = useCallback(({ run, times }: StressState) => (run ? showSafety(run.report.figures.safety / times) + '×' : ''), []);

    return (
        <Callout id={PEAK} marks={none} color={color} small>
            <span className="flex h-full items-center gap-1.5 px-2">
                <span className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
                <span style={{ fontVariationSettings: fontWeights.semibold }}>Peak</span>
                <Live read={stress} className={measureClass} />
                <span aria-hidden className="h-3 w-px bg-border" />
                <Live read={safety} className={measureClass} />
                <span className="hidden text-muted-foreground group-data-behind/tag:inline">behind</span>
            </span>
        </Callout>
    );
}

const none: readonly string[] = [];

function Tags({ partId }: { partId: string }) {

    const groups = useGroups();

    const rotation = useAssembly(({ model }) => {

        const part = model?.parts.find(({ id }) => id === partId);

        return part && 'transform' in part ? part.transform.rotation : undefined;
    });

    const up = useMemo(() => rotation && waysOf(rotation, undefined).up, [rotation]);

    const picked = useStress((state) => state.picked);

    const loads = useStress((state) => state.draft?.loads);

    const hasPeak = useStress((state) => Boolean(state.run && state.run.report.partId === state.draft?.partId && !state.isRunning && !isOutdated(state)));

    return (
        <AnimatePresence>
            {hasPeak && <PeakTag key={PEAK} />}
            {groups.map(({ key, group, ids }) => (
                <Callout key={key} id={key} marks={ids} color={group[0]!.type === 'hold' ? ink.hold : ink.load} small={ids.includes(picked ?? '')}>
                    {group.map((mark) => (
                        <MarkButton
                            key={mark.id}
                            mark={mark}
                            icon={iconOf(mark, up)}
                            load={loads?.find(({ id }) => id === mark.id)}
                            picked={mark.id === picked}
                            alone={group.length === 1}
                        />
                    ))}
                </Callout>
            ))}
        </AnimatePresence>
    );
}

/** Names of the marks and values of the answer, on the page over the canvas and under every tool. */
export function StressTags() {

    const tested = useTestedPart();

    if (tested === null) return null;

    return (
        // The agents' tags do not make room for these; these make room for them.
        <div data-agent-tags data-stress-tags className="pointer-events-none @container absolute inset-0 isolate overflow-hidden">
            <Tags key={tested} partId={tested} />
            <div
                ref={(root) => {

                    probe.root = root;
                    probe.value = root?.querySelector('[data-value]') ?? null;
                    probe.name = root?.querySelector('[data-name]') ?? null;
                }}
                aria-hidden
                style={{ opacity: 0 }}
                className="group/probe absolute top-0 left-0 z-20 transition-opacity duration-80"
            >
                <div
                    className={cn(
                        'glass glass-dense absolute top-3 left-3.5 flex w-max flex-col rounded-lg px-2 py-1 text-foreground shadow-surface-4 group-data-[side=left]/probe:right-3.5 group-data-[side=left]/probe:left-auto',
                        typeClass('caption'),
                    )}
                >
                    <span data-value className={measureClass} />
                    <span data-name className="text-muted-foreground" />
                </div>
            </div>
        </div>
    );
}
