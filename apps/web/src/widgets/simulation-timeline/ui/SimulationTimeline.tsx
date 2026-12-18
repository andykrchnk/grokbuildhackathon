import { useLayoutEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Play, Pause, RotateCcw } from 'lucide-react';

import { useConversation } from '@/features/send-prompt';
import type { Iteration, Objective } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { useSimulation, playback, history, replay, revisionPreview, simulate, StalePreviewError, speeds } from '@/entities/simulation';
import { Tool } from '@/shared/components/tool';
import { TooltipGroup } from '@/shared/ui/tooltip';
import { Select, SelectTrigger, SelectItem, SelectContent } from '@/shared/ui/select';
import { Slider } from '@/shared/ui/slider';

export function SimulationTimeline() {

    const model = useAssembly((state) => state.model);

    const experiment = useConversation((state) => state.experimentId);

    const iteration = model?.iterationId;

    const saved = useAssembly((state) => state.latest);

    const iterations = useQuery({
        queryKey: ['iterations', experiment, saved?.iterationId],
        enabled: Boolean(experiment && iteration),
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

    if (!query.data || loaded !== query.data)
        return (
            <section aria-label="CAD preview" className="shrink-0 flex items-center justify-between border-t bg-panel h-14 px-4 text-caption text-muted-foreground">
                <span>{liveTime !== undefined ? 'Live simulation' : 'sketch' in model ? 'Live sketch' : 'CAD preview'}</span>
                {query.error instanceof StalePreviewError ? (
                    <button onClick={() => window.location.reload()}>Design changed · Reload</button>
                ) : query.isError ? (
                    <button onClick={() => void query.refetch()}>Simulation unavailable · Retry</button>
                ) : (
                    <span className="tabular-nums">
                        {liveTime !== undefined ? liveTime.toFixed(2) + ' s' : 'sketch' in model ? 'Approximate geometry' : ready ? 'Simulating…' : 'Static model'}
                    </span>
                )}
            </section>
        );

    return (
        <>
            {iteration && experiment && iterations.data && <IterationPicker experiment={experiment} iteration={iteration} {...iterations.data} />}
            <PlaybackControls />
        </>
    );
}

function PlaybackControls() {

    const { playing, time, speed, duration } = useSimulation();

    return (
        <section aria-label="Simulation" className="@container shrink-0 border-t bg-panel select-none tabular-nums">
            <div className="flex flex-wrap items-center px-2 py-2 gap-y-1 @[448px]:px-3 @[448px]:gap-1">
                <TooltipGroup>
                    <Tool label={playing ? 'Pause' : 'Play'} onClick={playback.toggle} className="text-foreground">
                        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                    </Tool>
                    <Tool label="Reset" onClick={playback.reset}>
                        <RotateCcw />
                    </Tool>
                </TooltipGroup>
                <div className="order-first w-full px-2 @[448px]:order-none @[448px]:w-auto @[448px]:flex-1">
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
                <div className="flex gap-1 items-baseline text-caption whitespace-nowrap">
                    <span className="w-14 text-right font-mono">{time.toFixed(2).padStart(5, '0')} s</span>
                    <span className="hidden @[390px]:inline font-mono text-muted-foreground">/ {duration.toFixed(2)} s</span>
                </div>
                <div className="ml-auto @[448px]:ml-1">
                    <Select size="compact" value={String(speed)} onValueChange={(value) => playback.changeSpeed(Number(value))}>
                        <SelectTrigger aria-label="Playback speed" variant="borderless" className="min-w-0 w-17 px-1.5" />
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
        </section>
    );
}

function measurement(item: Iteration, objective?: Objective) {

    if (!objective) return '';

    const metric = item.evaluation.metrics.find((m) => m.metric === objective.metric && m.unit === objective.unit);

    const name = objective.metric.replace(/([A-Z])/g, ' $1').toLowerCase();

    if (!metric) return name + ' unavailable';

    return (name === metric.unit ? '' : name + ' ') + Number(metric.value.toFixed(3)) + (metric.unit === 'deg' ? '°' : ' ' + metric.unit);
}

function IterationPicker({ experiment, iteration, items, objectives, partial }: { experiment: string; iteration: string } & Awaited<ReturnType<typeof history>>) {

    function label(item: Iteration, index: number) {

        const outcome = item.evaluation.passed ? (partial ? 'Partial' : 'Passed') : 'Failed';

        return ['Iteration ' + String(index + 1).padStart(2, '0'), outcome, measurement(item, objectives[0])].filter(Boolean).join(' · ');
    }

    const latest = useAssembly((state) => state.latest);

    const current = items.find((item) => item.id === iteration);

    const change = useMutation({
        mutationFn: (id: string) => revisionPreview(experiment, id),
        onSuccess: (model) => {

            if (useAssembly.getState().latest === latest) useAssembly.getState().inspect(model.iterationId === latest?.iterationId ? (latest ?? model) : model);
        },
    });

    if (!current) return null;

    const summary = objectives
        .slice(1)
        .map((o) => measurement(current, o))
        .join(' · ');

    return (
        <div className="flex items-center justify-between border-t bg-panel px-3 h-10 text-caption shrink-0">
            <Select
                size="compact"
                value={iteration}
                disabled={change.isPending}
                onValueChange={(value) => {

                    if (value) change.mutate(String(value));
                }}
            >
                <SelectTrigger aria-label="Design iteration" variant="borderless" className="min-w-0 px-1.5" />
                <SelectContent className="min-w-56">
                    {items.map((item, index) => (
                        <SelectItem index={index} key={item.id} value={item.id}>
                            {label(item, index)}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <span title={summary} className="text-muted-foreground truncate">
                {change.isError ? 'Could not load iteration' : summary}
            </span>
        </div>
    );
}
