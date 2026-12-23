import { useMemo } from 'react';
import { Crosshair, Pause, Play } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

import type { StressReport, StressRun, StressTest } from '@repo/types';
import {
    exaggerationAt,
    formatNumber,
    fromField,
    loadScale,
    measure,
    quantityOf,
    rampGradient,
    readStress,
    stopFor,
    ticksTo,
    toField,
    units as unitSystems,
    useStress,
    type StressColor,
    type StressUnits,
} from '@/entities/stress';
import { focusCamera } from '@/features/control-camera';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Slider } from '@/shared/ui/slider';
import { Switch } from '@/shared/ui/switch';
import { Tabs, TabsItem } from '@/shared/ui/tabs';
import { Tooltip } from '@/shared/ui/tooltip';

import { multiple, Note } from './bits';
import { NumberField } from './NumberField';

const colors: { id: StressColor; label: string }[] = [
    { id: 'stress', label: 'Stress' },
    { id: 'safety', label: 'Safety' },
    { id: 'deflection', label: 'Deflection' },
];

/** What the colours stand for. The scale belongs to the load as set, so more load moves the part up the colours. */
function legendOf({ figures }: StressReport, color: StressColor, times: number, system: StressUnits) {

    const { peakMPa, deflectionMm, strength } = figures;

    /** The viewer hatches what is loaded beyond the strength of the material. */
    const isHatched = peakMPa * times > strength.limitMPa;

    if (color === 'safety') return { name: 'Strength in use', ticks: [0, 0.25, 0.5, 0.75, 1].map((at) => ({ at, text: at * 100 + '%' })), isHatched };

    const quantity = color === 'stress' ? 'stress' : 'length';

    const top = color === 'stress' ? peakMPa : deflectionMm;

    const full = measure(quantity, top, system);

    /** Smaller than any number that is written out. */
    const isTiny = full.value.startsWith('<');

    // Measured in the unit that is shown, so that the ticks are round numbers there.
    const shown = isTiny ? 0 : Number(full.value.replace(/[^\d.]/g, '')) || 0;

    return {
        name: (color === 'stress' ? 'Stress in ' : 'Movement in ') + full.unit,
        ticks: [
            ...ticksTo(shown)
                .map((value) => ({ at: shown ? value / shown : 0, text: formatNumber(value) }))
                .filter(({ text }) => !text.startsWith('<')),
            ...(isTiny ? [{ at: 1, text: full.value }] : []),
        ],
        limit: color === 'stress' && strength.limitMPa <= top ? strength.limitMPa / top : undefined,
        isHatched: isHatched && color === 'stress',
        /** Beyond the end of the scale everything is red. */
        cut: times > 1 + 1e-9 && !isTiny ? full.value + ' ' + full.unit : undefined,
    };
}

/** The same dark stripes on red as in the viewer. */
const hatch = 'repeating-linear-gradient(135deg, #21050a 0 2px, #d62f27 2px 5px)';

function Legend({ answer, color, times, units }: { answer: StressReport; color: StressColor; times: number; units: StressUnits }) {

    const { name, ticks, limit, isHatched, cut } = legendOf(answer, color, times, units);

    const redFrom = cut && 'Red is ' + cut + ' or more';

    return (
        <figure className={cn('text-muted-foreground', typeClass('caption', 'compact'))}>
            <figcaption className="mb-1 flex justify-between gap-2">
                {/* Both notes stand in one row, so the panel keeps its height while the load moves. The unit is in the first one. */}
                {isHatched && redFrom ? <span className="truncate text-foreground">{redFrom}</span> : <span className="truncate">{name}</span>}
                {isHatched ? (
                    <span className="flex shrink-0 items-center gap-1.5 text-foreground">
                        <span aria-hidden className="h-2.5 w-4 rounded-[3px]" style={{ background: hatch }} />
                        Beyond its strength
                    </span>
                ) : (
                    redFrom && <span className="shrink-0 text-foreground">{redFrom}</span>
                )}
            </figcaption>
            <div className="relative">
                <div className="h-2.5 rounded-[4px]" style={{ background: rampGradient() }} />
                {limit !== undefined && (
                    <span className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-foreground ring-[1.5px] ring-(--surface-3)" style={{ left: limit * 100 + '%' }} />
                )}
            </div>
            <div className="relative mt-1 h-3.5 font-mono tabular-nums">
                {ticks
                    .filter(({ at }) => limit === undefined || Math.abs(at - limit) > 0.18)
                    .map(({ at, text }) => (
                        <span
                            key={text}
                            className="absolute top-0 whitespace-nowrap"
                            style={{ left: at * 100 + '%', transform: at < 0.04 ? undefined : at > 0.94 ? 'translateX(-100%)' : 'translateX(-50%)' }}
                        >
                            {text}
                        </span>
                    ))}
                {limit !== undefined && (
                    <span
                        className="absolute top-0 whitespace-nowrap font-sans text-foreground"
                        style={{ left: limit * 100 + '%', transform: limit < 0.12 ? undefined : limit > 0.88 ? 'translateX(-100%)' : 'translateX(-50%)' }}
                    >
                        Strength
                    </span>
                )}
            </div>
        </figure>
    );
}

const amber = 'color-mix(in srgb, #f59e0b 26%, transparent)';

const red = 'color-mix(in srgb, #ef4444 30%, transparent)';

/** The thumb's middle travels between 10 px in from either end of the track. */
const onTrack = (share: number) => 'calc(10px + ' + share + ' * (100% - 20px))';

/** Marks under the slider: the load as set, the most that keeps every limit, and where the part gives way. */
function Marks({ reachAt, limitAt, setAt }: { reachAt: number; limitAt: number; setAt: number }) {

    // What matters most is named first; a name without room stays away.
    const named = [
        { at: setAt, text: 'As set', width: 0.11 },
        { at: limitAt, text: 'Gives way', width: 0.17 },
        { at: reachAt, text: 'Max', width: 0.08 },
    ].filter(({ at }) => at > 0 && at < 1);

    const taken: [number, number][] = [];

    const shown = named.filter(({ at, width }) => {

        const middle = Math.min(1 - width / 2, Math.max(width / 2, at));

        const span: [number, number] = [middle - width / 2 - 0.02, middle + width / 2 + 0.02];

        if (taken.some(([from, to]) => span[0] < to && span[1] > from)) return false;
        taken.push(span);

        return true;
    });

    return (
        <div aria-hidden className={cn('relative h-5 text-muted-foreground', typeClass('caption', 'compact'))}>
            {named.map(({ at, text }) => (
                <span key={text} className="absolute top-0 h-1.5 w-px bg-muted-foreground/60" style={{ left: onTrack(at) }} />
            ))}
            {shown.map(({ at, text, width }) => (
                <span
                    key={text}
                    className="absolute top-2 whitespace-nowrap"
                    style={{ left: onTrack(at), transform: at > 1 - width / 2 ? 'translateX(calc(-100% + 8px))' : at < width / 2 ? undefined : 'translateX(-50%)' }}
                >
                    {text}
                </span>
            ))}
        </div>
    );
}

function LoadSlider({ test, answer, times, units }: { test: StressTest; answer: StressReport; times: number; units: StressUnits }) {

    const { figures } = answer;

    const set = useStress((state) => state.set);

    const { reach, limit } = readStress({ ...answer, requiredSafety: test.requiredSafety, maxDeflectionMm: test.maxDeflectionMm }, 1);

    const scale = useMemo(() => loadScale({ reach, limit }), [reach, limit]);

    const steps = useMemo(() => scale.stops.map(({ at }) => at), [scale]);

    const { applied } = figures;

    const quantity = applied && quantityOf(applied.unit);

    const setAt = stopFor(scale, 1).at;

    // The colour of the track says what the load does there: nothing, eats into the reserve, breaks it.
    const track = [
        'transparent ' + onTrack(Math.min(1, scale.reachAt)),
        amber + ' ' + onTrack(Math.min(1, scale.reachAt)),
        amber + ' ' + onTrack(Math.min(1, scale.limitAt)),
        red + ' ' + onTrack(Math.min(1, scale.limitAt)),
    ].join(', ');

    return (
        <div>
            <div className="flex h-7 items-center gap-2">
                <span className={cn('text-foreground', typeClass('body', 'compact'))}>Load</span>
                <span className={cn('font-mono tabular-nums text-muted-foreground', typeClass('body', 'compact'))}>{multiple(times)}</span>
                <NumberField
                    className="ml-auto w-28 [&_input]:text-right"
                    label="Load to look at"
                    value={quantity ? toField(quantity, applied.value * times, units) : Number(times.toPrecision(4))}
                    unit={quantity ? unitSystems[units].of[quantity].name : '×'}
                    min={0}
                    onChange={(value) => value !== undefined && set({ times: Math.min(scale.end, quantity ? fromField(quantity, value, units) / applied.value : value) })}
                />
            </div>
            <div onDoubleClick={() => set({ times: 1 })}>
                <Slider
                    size="compact"
                    label="Load"
                    className="mb-0"
                    steps={steps}
                    value={stopFor(scale, times).at}
                    formatValue={(at) => multiple(scale.stops.reduce((best, stop) => (Math.abs(stop.at - at) < Math.abs(best.at - at) ? stop : best)).times)}
                    showValue={false}
                    trackStyle={{ backgroundImage: 'linear-gradient(to right, ' + track + ')' }}
                    hideFill
                    thumbColor="var(--fluid-accent)"
                    onChange={(at) => {

                        if (typeof at === 'number') set({ times: scale.stops.reduce((best, stop) => (Math.abs(stop.at - at) < Math.abs(best.at - at) ? stop : best)).times });
                    }}
                />
            </div>
            <Marks setAt={setAt} reachAt={scale.reachAt} limitAt={scale.limitAt} />
        </div>
    );
}

/** Play and pause in one cell, so the button never changes its size. */
function SwingButton({ isSwinging, disabled, onToggle }: { isSwinging: boolean; disabled: boolean; onToggle: () => void }) {

    const label = isSwinging ? 'Stop the bending' : 'Bend back and forth';

    const Icon = isSwinging ? Pause : Play;

    return (
        <Tooltip content={label}>
            <Button variant="ghost" size="icon-compact" aria-label={label} disabled={disabled} onClick={onToggle}>
                <span className="grid size-3.5 place-items-center">
                    <AnimatePresence initial={false}>
                        <motion.span
                            key={label}
                            className="col-start-1 row-start-1 flex"
                            initial={{ opacity: 0, scale: 0.6 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.6, transition: spring.fast.exit }}
                            transition={spring.fast}
                        >
                            <Icon size={14} />
                        </motion.span>
                    </AnimatePresence>
                </span>
            </Button>
        </Tooltip>
    );
}

/** How the answer is drawn on the part: which colours, at which load, and how far it bends. */
export function View({ test, answer, field, isDrawn }: { test: StressTest; answer: StressReport; field: StressRun['field'] | undefined; isDrawn: boolean }) {

    const { color, times, units, isBending, isSwinging, set } = useStress();

    // Without motion nothing would swing.
    const isStill = useReducedMotion() ?? false;

    const factor = field ? exaggerationAt(field, Math.max(times, 1e-6)) : undefined;

    return (
        <section aria-label="View" className="flex flex-col gap-3">
            <Tabs
                size="compact"
                idPrefix="stress-view"
                selectedIndex={colors.findIndex((one) => one.id === color)}
                onSelect={(index) => set({ color: colors[index]!.id })}
                aria-label="Colours"
                className="w-full [&>button]:flex-1"
            >
                {colors.map(({ id, label }, index) => (
                    <TabsItem key={id} index={index} label={label} className="justify-center" />
                ))}
            </Tabs>
            <Legend answer={answer} color={color} times={times} units={units} />
            <LoadSlider test={test} answer={answer} times={times} units={units} />
            <div className="flex h-7 items-center gap-1">
                <Switch
                    size="compact"
                    className="-ml-2"
                    label="Exaggerate bending"
                    checked={isBending}
                    disabled={!isDrawn}
                    onToggle={() => set({ isBending: !isBending, ...(isBending && { isSwinging: false }) })}
                />
                <span className={cn('ml-auto font-mono tabular-nums text-muted-foreground', typeClass('caption'))}>
                    {isBending && factor ? (factor > 1e6 ? 'over ×' + formatNumber(1e6) : '×' + formatNumber(factor, 2)) : ''}
                </span>
                {!isStill && <SwingButton isSwinging={isSwinging} disabled={!isDrawn} onToggle={() => set({ isSwinging: !isSwinging, ...(!isSwinging && { isBending: true }) })} />}
            </div>
            <div className="flex items-center gap-2">
                <Button variant="secondary" size="compact" leadingIcon={Crosshair} className="shrink-0" onClick={() => focusCamera(test.partId, answer.figures.peakAt)}>
                    Find weak point
                </Button>
                <Note className="line-clamp-2 min-w-0 flex-1">
                    <span title={answer.figures.peakOn}>{answer.figures.peakOn}</span>
                </Note>
            </div>
        </section>
    );
}
