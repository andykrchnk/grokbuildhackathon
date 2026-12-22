import { useLayoutEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Play, Pause, RotateCcw } from 'lucide-react';

import { useConversation } from '@/features/send-prompt';
import type { Iteration, Objective } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { useSimulation, playback, history, replay, revisionPreview, simulate, StalePreviewError, speeds } from '@/entities/simulation';
import { Tool } from '@/shared/components/tool';
import { Elevated } from '@/shared/lib/elevated';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { TooltipGroup } from '@/shared/ui/tooltip';
import { Select, SelectTrigger, SelectItem, SelectContent } from '@/shared/ui/select';
import { Slider } from '@/shared/ui/slider';

// Seconds at a fixed width ("03.40"), so the readout never shifts while it plays.
function seconds(value: number) {

    return value.toFixed(2).padStart(5, '0');
}

// Every control is compact (28px). The card's 6px padding leaves 12 - 6 = 6px
// for concentric corners, so items take rounded-md instead of their stock 8px.
const item = 'rounded-md';

/**
 * The simulation as one floating card over the canvas. Before a run is loaded
 * it is a single status row (CAD preview, live sketch or live simulation, with
 * Retry or Reload when the run cannot load). Once loaded it holds the design
 * iteration picker over the transport. Narrow (the 336px bottom-left card) the
 * transport stacks into two rows on shared edges; from 520px it is one row.
 */
export function SimulationTimeline({ className }: { className?: string }) {

    const model = useAssembly((state) => state.model);

    const experiment = useConversation((state) => state.experimentId);

    const iteration = model?.iterationId;

    const saved = useAssembly((state) => state.latest);

    const iterations = useQuery({
        queryKey: ['iterations', experiment, saved?.iterationId],
        enabled: Boolean(experiment),
        queryFn: ({ signal }) => history(experiment ?? '', signal),
        retry: false,
    });

    const revision = model?.revision;

    const liveTime = useSimulation((state) => state.live?.time);

    const loaded = useSimulation((state) => state.result);

    const ready = !!(experiment && (iteration || (revision && model?.joints?.length && model.parts.some((part) => part.motion === 'dynamic'))));

    const query = useQuery({
        queryKey: ['simulation', experiment, revision, iteration],
        enabled: ready,
        queryFn: ({ signal }) => {

            if (experiment && iteration) return replay(experiment, iteration, signal);

            if (!experiment || !revision) throw new Error('Missing design revision');

            return simulate({ experimentId: experiment, revision }, signal);
        },
        staleTime: Infinity,
        retry: false,
    });

    useLayoutEffect(() => {

        playback.load(query.data ?? null);

        return () => playback.load(null);
    }, [query.data]);

    if (!model) return null;

    const playable = query.data && loaded === query.data;

    return (
        <section aria-label="Simulation" className={cn('select-none tabular-nums', className)}>
            <h2 className="sr-only">Simulation timeline</h2>
            <Elevated offset={2} shadowLevel={4} className="glass @container rounded-xl p-1.5">
                {playable ? (
                    <>
                        {experiment && iterations.data && <IterationPicker experiment={experiment} iteration={iteration} {...iterations.data} />}
                        <PlaybackControls />
                    </>
                ) : (
                    <div className={cn('flex h-7 items-center justify-between gap-3 pl-1.5', typeClass('caption'))}>
                        <span className="truncate text-muted-foreground">{liveTime !== undefined ? 'Live simulation' : 'sketch' in model ? 'Live sketch' : 'CAD preview'}</span>
                        {query.error instanceof StalePreviewError ? (
                            <span className="flex shrink-0 items-center gap-1.5">
                                <span className="text-muted-foreground">Design changed</span>
                                <Button size="compact" variant="secondary" className={item} onClick={() => window.location.reload()}>
                                    Reload
                                </Button>
                            </span>
                        ) : query.isError ? (
                            <span className="flex shrink-0 items-center gap-1.5">
                                <span className="text-muted-foreground">Simulation unavailable</span>
                                <Button size="compact" variant="secondary" className={item} onClick={() => void query.refetch()}>
                                    Retry
                                </Button>
                            </span>
                        ) : (
                            <span className={cn('shrink-0 pr-1.5', liveTime !== undefined && 'font-mono')}>
                                {liveTime !== undefined ? seconds(liveTime) + ' s' : 'sketch' in model ? 'Approximate geometry' : ready ? 'Simulating…' : 'Static model'}
                            </span>
                        )}
                    </div>
                )}
            </Elevated>
        </section>
    );
}

function PlaybackControls() {

    const { playing, time, speed, duration } = useSimulation();

    return (
        <div className="flex flex-wrap items-center gap-1">
            <div className="flex items-center gap-0.5">
                <TooltipGroup>
                    <Tool label={playing ? 'Pause' : 'Play'} onClick={playback.toggle} size="icon-compact" className={cn(item, 'text-foreground')}>
                        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                    </Tool>
                    <Tool label="Reset" onClick={playback.reset} size="icon-compact" className={item}>
                        <RotateCcw />
                    </Tool>
                </TooltipGroup>
            </div>
            <div className="order-first flex min-w-0 basis-full items-center gap-2 @[520px]:order-none @[520px]:basis-0 @[520px]:grow @[520px]:px-1">
                {/* The slider's 36px press target overhangs its row by 4px on
                    each side, so the row lays out at the 28px control height. */}
                <div className="-my-1 min-w-0 flex-1">
                    <Slider
                        size="compact"
                        className="mb-0"
                        label="Simulation time"
                        showHoverValue={false}
                        showValue={false}
                        min={0}
                        max={duration}
                        value={Number(time.toFixed(2))}
                        step={0.01}
                        onChange={(value) => {

                            if (typeof value === 'number') playback.seek(value);
                        }}
                        fillClassName="bg-fluid-accent/35"
                        thumbColor="var(--fluid-accent)"
                    />
                </div>
                <p className={cn('flex shrink-0 items-baseline gap-1 whitespace-nowrap font-mono', typeClass('caption'))}>
                    <span>{seconds(time)} s</span>
                    <span className="text-muted-foreground">/ {seconds(duration)} s</span>
                </p>
            </div>
            <div className="ml-auto flex items-center">
                <Select size="compact" value={String(speed)} onValueChange={(value) => playback.changeSpeed(Number(value))}>
                    <SelectTrigger aria-label="Playback speed" variant="borderless" className={cn(item, 'w-15 min-w-0 px-1.5')} />
                    <SelectContent className="min-w-24">
                        {speeds.map((rate, index) => (
                            <SelectItem index={index} key={rate} value={String(rate)}>
                                {rate + '×'}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        </div>
    );
}

function measurement(item: Iteration, objective?: Objective) {

    if (!objective) return '';

    const metric = item.evaluation.metrics.find((m) => m.metric === objective.metric && m.unit === objective.unit);

    const name = objective.metric.replace(/([A-Z])/g, ' $1').toLowerCase();

    if (!metric) return name + ' unavailable';

    return (name === metric.unit ? '' : name + ' ') + Number(metric.value.toFixed(3)) + (metric.unit === 'deg' ? '°' : ' ' + metric.unit);
}

// The design iteration and its secondary measurements, as the card's top row
// over a hairline. The picker keeps its natural width and the measurements
// truncate into the rest, with the full text in their title.
/** Stands for the design as it is now when it differs from every iteration. */
const EDITED = 'edited';

function IterationPicker({ experiment, iteration, items, objectives, partial }: { experiment: string; iteration: string | undefined } & Awaited<ReturnType<typeof history>>) {

    function label(entry: Iteration, index: number) {

        const outcome = entry.evaluation.passed ? (partial ? 'Partial' : 'Passed') : 'Failed';

        return ['Iteration ' + String(index + 1).padStart(2, '0'), outcome, measurement(entry, objectives[0])].filter(Boolean).join(' · ');
    }

    const latest = useAssembly((state) => state.latest);

    const current = items.find((entry) => entry.id === iteration);

    // A new material belongs to no iteration until the next run.
    const edited = latest && !latest.iterationId;

    const change = useMutation({
        mutationFn: async (id: string) => (id === EDITED && latest ? latest : revisionPreview(experiment, id)),
        onSuccess: (model) => {

            if (useAssembly.getState().latest === latest) useAssembly.getState().inspect(model.iterationId === latest?.iterationId ? (latest ?? model) : model);
        },
    });

    if (!items.length || (!current && !edited)) return null;

    const summary = objectives
        .slice(1)
        .map((o) => current && measurement(current, o))
        .filter(Boolean)
        .join(' · ');

    return (
        <div className="-mx-1.5 mb-1.5 border-b px-1.5 pb-1.5">
            <div className={cn('flex h-7 items-center gap-2', typeClass('caption'))}>
                <div className="min-w-0 shrink">
                    <Select
                        size="compact"
                        value={current?.id ?? EDITED}
                        disabled={change.isPending}
                        onValueChange={(value) => {

                            if (value) change.mutate(String(value));
                        }}
                    >
                        <SelectTrigger aria-label="Design iteration" variant="borderless" className={cn(item, 'min-w-0 px-1.5')} />
                        <SelectContent className="min-w-56">
                            {items.map((entry, index) => (
                                <SelectItem index={index} key={entry.id} value={entry.id}>
                                    {label(entry, index)}
                                </SelectItem>
                            ))}
                            {edited && (
                                <SelectItem index={items.length} value={EDITED}>
                                    Current design · not tested yet
                                </SelectItem>
                            )}
                        </SelectContent>
                    </Select>
                </div>
                <span title={summary} className="min-w-0 flex-1 truncate pr-1.5 text-right text-muted-foreground">
                    {change.isError ? 'Could not load iteration' : summary}
                </span>
            </div>
        </div>
    );
}
