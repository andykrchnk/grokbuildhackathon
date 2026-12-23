import { motion } from 'motion/react';

import { showSafety, type StressReport, type StressTest } from '@repo/types';
import {
    formatNumber,
    measure,
    meterAt,
    outcomeNames,
    quantityOf,
    readStress,
    show,
    showOverload,
    showShare,
    useStress,
    type StressOutcome,
    type StressUnits,
} from '@/entities/stress';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Badge, badgeColors } from '@/shared/ui/badge';
import { Skeleton } from '@/shared/ui/skeleton';
import { TooltipGroup } from '@/shared/ui/tooltip';

import { Amount, multiple, outcomeColors, Term } from './bits';
import { Doubts } from './Doubts';

/** Where the safety factor stands between giving way and plenty, against the one that is asked for. */
function Meter({ reserve, outcome, required }: { reserve: number; outcome: StressOutcome; required: number }) {

    const at = meterAt(reserve) * 100 + '%';

    const goal = meterAt(required);

    // The names of the ticks keep out of each other's way.
    const isGoalRight = goal > 0.7;

    const tick = 'absolute top-0 h-2 w-px -translate-x-1/2 bg-muted-foreground';

    return (
        <div aria-hidden className="pt-1.5">
            <div className="relative h-1.5 rounded-full bg-active">
                <motion.div
                    className="absolute inset-0 origin-left rounded-full bg-foreground/20"
                    initial={false}
                    animate={{ clipPath: 'inset(0 ' + (1 - meterAt(reserve)) * 100 + '% 0 0 round 99px)' }}
                    transition={spring.fast}
                />
                {/* Comes in from the left with the marker at its end: pushed out to the right it would make the panel scroll sideways. */}
                <motion.div className="absolute inset-y-0 right-full w-full" initial={false} animate={{ x: at }} transition={spring.fast}>
                    <span
                        className="absolute top-1/2 left-full size-3 -translate-1/2 rounded-full ring-2 ring-(--surface-3)"
                        style={{ background: badgeColors[outcomeColors[outcome]] }}
                    />
                </motion.div>
            </div>
            <div className={cn('relative mt-1.5 h-6 text-muted-foreground', typeClass('caption', 'compact'))}>
                <span className={tick} style={{ left: meterAt(1) * 100 + '%' }} />
                {goal > meterAt(1.25) && (
                    <span className="absolute top-2.5 -translate-x-full pr-0.5 font-mono tabular-nums" style={{ left: 'calc(' + meterAt(1) * 100 + '% + 8px)' }}>
                        1×
                    </span>
                )}
                <span className={cn(tick, 'w-0.5 bg-foreground')} style={{ left: goal * 100 + '%' }} />
                <span
                    className={cn('absolute top-2.5 whitespace-nowrap text-foreground', isGoalRight ? '-translate-x-full' : '-translate-x-1')}
                    style={{ left: 'calc(' + goal * 100 + '% ' + (isGoalRight ? '+ 4px' : '+ 0px') + ')' }}
                >
                    Needs <span className="font-mono tabular-nums">{formatNumber(required)}×</span>
                </span>
                {!isGoalRight && <span className="absolute top-2.5 right-0 font-mono tabular-nums">100×</span>}
            </div>
        </div>
    );
}

interface VerdictProps {
    test: StressTest;
    answer: StressReport;
    times: number;
    units: StressUnits;
    /** In a sheet the meter stands below the doubts, which would otherwise start under its lower edge. */
    compact: boolean;
}

/** The one number that matters, what it means, and where it stands against what was asked for. */
export function Verdict({ test, answer, times, units, compact }: VerdictProps) {

    // The words speak of the load that is shown, which is not always the load as set.
    const shown = Math.max(times, 1e-6);

    const { sentence, outcome, safety, limit } = readStress({ requiredSafety: test.requiredSafety, maxDeflectionMm: test.maxDeflectionMm, figures: answer.figures }, shown, units);

    // A slender part can buckle long before its material is used up. The number that counts is the one that comes first.
    const reserve = limit / shown;

    const buckles = reserve < safety && reserve <= 1000;

    const isOver = reserve < 1;

    return (
        <section aria-label="Verdict" className="flex flex-col">
            <div className="flex items-end justify-between gap-3">
                {/* Digits of one width, never rounded up over a limit, so the number holds still while the load moves. */}
                <p className={cn('font-mono tabular-nums text-foreground', typeClass('display'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                    <span className="sr-only">Safety factor </span>
                    {showSafety(reserve)}
                    <span className={cn('text-muted-foreground', typeClass('title'))}>×</span>
                </p>
                <Badge variant="solid" size="compact" color={outcomeColors[outcome]} className="mb-1.5 gap-1.5">
                    <span className="flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full" style={{ background: badgeColors[outcomeColors[outcome]] }} />
                        {outcomeNames[outcome]}
                    </span>
                </Badge>
            </div>
            <p className={cn('text-muted-foreground', typeClass('caption'))}>
                {isOver ? (
                    <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
                        Overloaded {showOverload(1 / Math.max(reserve, 1e-6))} times
                    </span>
                ) : (
                    'Safety factor' + (buckles ? ' against buckling' : '')
                )}
                {times !== 1 && ' at ' + multiple(times) + ' load'}
            </p>
            {!compact && <Meter reserve={reserve} outcome={outcome} required={test.requiredSafety} />}
            {/* Two lines of room, so nothing below moves when the words change. A wide sheet needs only one. */}
            <p className={cn('mt-1 min-h-10 text-pretty text-foreground', compact && 'min-[560px]:min-h-5', typeClass('body'))}>{sentence}</p>
        </section>
    );
}

/** Four cells with one hairline each way, so there is no box in a box. */
const grid = 'grid grid-cols-2 border-y';

const cell = 'flex min-w-0 flex-col py-2 even:border-l even:pl-3 nth-[n+3]:border-t odd:pr-3';

function Figure({ name, hint, value, unit, note }: { name: string; hint: string; value: string; unit?: string; note: string }) {

    return (
        <div className={cell}>
            <Term hint={hint}>{name}</Term>
            <Amount value={value} unit={unit} className={typeClass('title', 'compact')} />
            <span className={cn('truncate text-muted-foreground', typeClass('caption', 'compact'))} title={note}>
                {note}
            </span>
        </div>
    );
}

/** What everything that pushes adds up to at a multiple of the set loads. */
function loadAt({ applied }: StressReport['figures'], times: number, units: StressUnits) {

    if (!Number.isFinite(times)) return { value: 'No limit' };

    // Far beyond the set load an exact number only looks exact.
    if (times >= 1000) return { value: '>1000×', unit: 'this load' };

    return applied ? measure(quantityOf(applied.unit), applied.value * times, units) : { value: formatNumber(times) + '×', unit: 'its weight' };
}

export function Figures({ test, answer, times, units }: { test: StressTest; answer: StressReport; times: number; units: StressUnits }) {

    const { figures } = answer;

    const { peakMPa, deflectionMm, reach, limit, safety } = readStress({ ...answer, requiredSafety: test.requiredSafety, maxDeflectionMm: test.maxDeflectionMm }, times, units);

    const buckles = Boolean(figures.buckling && figures.buckling < figures.safety);

    const isBrittle = Boolean(figures.strength.brittle);

    // With a deflection limit, bending can end the load before the reserve does.
    const bendsFirst = Boolean(test.maxDeflectionMm) && reach * test.requiredSafety < limit * 0.999;

    return (
        <TooltipGroup>
            <section aria-label="Key figures" className={grid}>
                <Figure
                    name="Peak stress"
                    hint={'The hardest working spot of the part. ' + figures.strength.name + ' takes ' + show('stress', figures.strength.limitMPa, units) + '.'}
                    {...measure('stress', peakMPa, units)}
                    note={showShare(1 / safety) + ' of the strength'}
                />
                <Figure
                    name="Deflection"
                    hint="How far the part moves under the load, at the spot that moves the most."
                    {...measure('length', deflectionMm, units)}
                    note={test.maxDeflectionMm ? show('length', test.maxDeflectionMm, units) + ' allowed' : 'No limit set'}
                />
                <Figure
                    name="Max load"
                    hint="The largest load that still keeps every limit you have set."
                    {...loadAt(figures, reach, units)}
                    note={
                        bendsFirst && test.maxDeflectionMm
                            ? 'Then it bends over ' + show('length', test.maxDeflectionMm, units)
                            : 'Keeps ' + formatNumber(test.requiredSafety) + '× in reserve'
                    }
                />
                <Figure
                    name="Gives way at"
                    hint={
                        buckles
                            ? 'The load at which the part suddenly buckles to the side.'
                            : isBrittle
                              ? 'The load at which the weakest spot starts to crack.'
                              : 'The load at which the weakest spot no longer springs back.'
                    }
                    {...loadAt(figures, limit, units)}
                    note={buckles ? 'Then it buckles' : isBrittle ? 'Then it cracks' : 'Then it stays bent'}
                />
            </section>
        </TooltipGroup>
    );
}

/** Holds the place of the verdict and the figures while the first answer is calculated. */
export function VerdictSkeleton() {

    return (
        <div aria-hidden className="flex flex-col gap-3">
            <div className="flex h-[164px] flex-col">
                <div className="flex items-end justify-between">
                    <Skeleton className="h-9 w-28" />
                    <Skeleton className="mb-1.5 h-5 w-24" />
                </div>
                <Skeleton className="mt-1.5 h-3 w-20" />
                <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
                <Skeleton className="mt-9 h-3.5 w-full" />
            </div>
            <div className={grid}>
                {[0, 1, 2, 3].map((number) => (
                    <div key={number} className={cn(cell, 'h-[67px] gap-1.5')}>
                        <Skeleton className="h-3 w-16" />
                        <Skeleton className="h-4 w-20" />
                    </div>
                ))}
            </div>
        </div>
    );
}

/** Keeps the figures in step with the load slider without drawing the rest of the panel again. */
export function LiveVerdict({ test, answer, compact }: { test: StressTest; answer: StressReport; compact: boolean }) {

    const times = useStress((state) => state.times);

    const units = useStress((state) => state.units);

    const { doubts, outcome, limit } = readStress({ ...test, figures: answer.figures }, times);

    return (
        <>
            <Verdict test={test} answer={answer} times={times} units={units} compact={compact} />
            <Doubts doubts={doubts} isMinor={outcome === 'pass'} />
            {compact && <Meter reserve={limit / Math.max(times, 1e-6)} outcome={outcome} required={test.requiredSafety} />}
            <Figures test={test} answer={answer} times={times} units={units} />
        </>
    );
}
