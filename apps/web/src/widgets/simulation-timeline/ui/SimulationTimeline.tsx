import { useLayoutEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Play, Pause, RotateCcw, Check, X, ChevronDown } from 'lucide-react';

import { useConversation } from '@/features/send-prompt';
import type { Iteration, Objective } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { useSimulation, playback, history, replay, revisionPreview, simulate, StalePreviewError, speeds } from '@/entities/simulation';
import { Elevated } from '@/shared/lib/elevated';
import { badgeColors } from '@/shared/ui/badge';
import { Tool } from '@/shared/components/tool';
import { TooltipGroup } from '@/shared/ui/tooltip';
import { Select, SelectTrigger, SelectItem, SelectContent } from '@/shared/ui/select';
import { Slider } from '@/shared/ui/slider';

export function SimulationTimeline({ experimentId }: { experimentId?: string }) {

    const model = useAssembly((state) => state.model);

    const experiment = useConversation((state) => experimentId ?? state.experimentId);

    const checksReady = useConversation((state) => state.progress.checksReady);

    const iteration = model?.iterationId;

    const saved = useAssembly((state) => state.latest);

    const iterations = useQuery({
        queryKey: ['iterations', experiment, saved?.iterationId],
        enabled: Boolean(experiment && (iteration || checksReady)),
        queryFn: ({ signal }) => history(experiment ?? '', signal),
        retry: false,
    });

    const revision = model?.revision;

    const liveTime = useSimulation((state) => state.live?.time);

    const loaded = useSimulation((state) => state.result);

    const ready = !!(experiment && (iteration || (revision && model?.joints?.length && model.parts.some((part) => part.motion === 'dynamic'))));

    const query = useQuery({
        queryKey: ['simulation', experiment, revision, iteration],
        enabled: ready && liveTime === undefined,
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

    const checks = iteration || checksReady ? iterations.data : undefined;

    const current = checks?.items.find((item) => item.id === iteration);

    if (!model && !checks?.objectives.length && !(checksReady && iterations.isError)) return null;

    return (
        <Elevated offset={2} shadowLevel={5} className="glass glass-dense overflow-hidden rounded-2xl">
            {iterations.isError && (iteration || checksReady) && (
                <button type="button" onClick={() => void iterations.refetch()} className="w-full p-3 text-caption">
                    Checks unavailable · Retry
                </button>
            )}
            {checks && experiment && (
                <>
                    {iteration && <IterationPicker experiment={experiment} iteration={iteration} {...checks} />}
                    {checks.objectives.length > 0 && <Requirements objectives={checks.objectives} current={current} />}
                </>
            )}
            {model &&
                (liveTime === undefined && query.data && loaded === query.data ? (
                    <PlaybackControls />
                ) : (
                    <section aria-label="CAD preview" className="flex items-center justify-between border-t px-4 h-10 text-caption text-muted-foreground">
                        <span>{liveTime !== undefined ? 'Live simulation' : 'sketch' in model ? 'Live sketch' : 'CAD preview'}</span>
                        {liveTime !== undefined ? (
                            <span className="font-mono tabular-nums">{liveTime.toFixed(2)} s</span>
                        ) : query.error instanceof StalePreviewError ? (
                            <button onClick={() => window.location.reload()}>Design changed · Reload</button>
                        ) : query.isError ? (
                            <button onClick={() => void query.refetch()}>Simulation unavailable · Retry</button>
                        ) : (
                            <span>{'sketch' in model ? 'Approximate geometry' : ready ? 'Simulating…' : 'Static model'}</span>
                        )}
                    </section>
                ))}
        </Elevated>
    );
}

function PlaybackControls() {

    const { playing, time, speed, duration } = useSimulation();

    return (
        <section aria-label="Simulation" className="@container shrink-0 border-t select-none tabular-nums">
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

function formatValue(value: number, unit: string) {

    return Number(value.toFixed(3)) + (unit === 'deg' ? '°' : ' ' + unit);
}

function Requirements({ objectives, current }: { objectives: readonly Objective[]; current?: Iteration }) {

    const evaluation = current?.evaluation;

    const [expanded, setExpanded] = useState(() => globalThis.matchMedia?.('(min-width: 1240px)').matches ?? true);

    const failed = evaluation && !evaluation.passed ? evaluation.failures.length : 0;

    return (
        <section aria-label="Frozen checks" className="px-3.5 py-2.5 text-caption">
            <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="flex items-center justify-between w-full rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
            >
                <span className="flex items-center gap-1">
                    Frozen checks
                    <ChevronDown className={expanded ? 'size-3.5 rotate-180' : 'size-3.5'} />
                </span>
                <span>{expanded ? (evaluation ? 'Measured' : 'Target') : evaluation ? (failed ? failed + ' failed' : 'Passed') : objectives.length + ' targets'}</span>
            </button>
            <div hidden={!expanded} className="mt-1.5 max-h-[min(22dvh,10rem)] overflow-auto">
                {objectives.map((o) => {

                    const metric = evaluation?.metrics.find((m) => m.metric === o.metric && m.unit === o.unit);

                    const failure = evaluation && !evaluation.passed ? evaluation.failures.find((f) => f.objectiveId === o.id) : undefined;

                    const name = o.metric.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

                    const target = (o.operator === 'atLeast' ? '≥ ' : '≤ ') + formatValue(o.target, o.unit);

                    return (
                        <div key={o.id} title={failure?.reason ?? name + ' ' + target} className="flex h-6 items-center gap-2 whitespace-nowrap tabular-nums">
                            <span className="truncate">{name}</span>
                            <span className={evaluation ? 'text-muted-foreground' : 'ml-auto'}>{target}</span>
                            {evaluation && (
                                <span className="ml-auto flex items-center gap-1">
                                    {metric ? formatValue(metric.value, metric.unit) : '—'}
                                    {failure ? (
                                        <X aria-label="Failed" className="size-3.5" color={badgeColors.red} />
                                    ) : (
                                        metric && <Check aria-label="Passed" className="size-3.5" color={badgeColors.green} />
                                    )}
                                </span>
                            )}
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

function IterationPicker({ experiment, iteration, items, partial }: { experiment: string; iteration: string } & Awaited<ReturnType<typeof history>>) {

    function label(item: Iteration, index: number) {

        const outcome = item.evaluation.passed ? (partial ? 'Partial' : 'Passed') : 'Failed';

        return 'Iteration ' + String(index + 1).padStart(2, '0') + ' · ' + outcome;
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

    return (
        <div className="flex items-center justify-between border-b px-2 h-10 text-caption">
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
            {change.isError && (
                <span role="alert" className="text-muted-foreground truncate">
                    Could not load iteration
                </span>
            )}
        </div>
    );
}
