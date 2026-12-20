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

export function SimulationTimeline({ experimentId, stacked = false }: { experimentId?: string; stacked?: boolean }) {

    const model = useAssembly((state) => state.model);

    const experiment = useConversation((state) => experimentId ?? state.experimentId);

    const checksReady = useConversation((state) => state.progress.checksReady);

    const review = useConversation((state) => state.progress.review);

    const reviewing = useConversation((state) => state.progress.stage === 'Reviewing');

    const iteration = model?.iterationId;

    const [visionOpen, setVisionOpen] = useState(false);

    const visibleReview = review && review.iterationId === iteration ? review : undefined;

    const autoReplay = reviewing && visibleReview?.iterationId ? visibleReview.requestId : undefined;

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

    useLayoutEffect(() => {

        if (autoReplay && query.data && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !useSimulation.getState().playing) playback.toggle();
    }, [autoReplay, query.data]);

    const checks = iteration || checksReady ? iterations.data : undefined;

    const index = checks?.items.findIndex((item) => item.id === iteration) ?? -1;

    const current = checks?.items[index];

    if (!model && !checks?.objectives.length && !(checksReady && iterations.isError)) return null;

    return (
        <Elevated offset={2} shadowLevel={5} className="glass glass-dense overflow-hidden rounded-2xl">
            <div className="max-h-[max(6rem,calc(100dvh-17rem))] overflow-y-auto">
                {visibleReview && (
                    <section aria-label="Agent vision" className="border-b px-3 py-2 text-caption">
                        <div className="flex items-center gap-2">
                            {stacked ? (
                                <button type="button" className="flex items-center gap-1 font-medium" aria-expanded={visionOpen} onClick={() => setVisionOpen(!visionOpen)}>
                                    Agent vision <ChevronDown className={visionOpen ? 'size-3.5 rotate-180' : 'size-3.5'} />
                                </button>
                            ) : (
                                <span className="font-medium">Agent vision</span>
                            )}
                            <span className="text-muted-foreground">{reviewing ? (visibleReview.observing ? 'Reviewing motion…' : 'Reviewing…') : 'Reviewed'}</span>
                            <button
                                className="ml-auto rounded p-1 hover:bg-hover"
                                type="button"
                                aria-label="Dismiss agent vision"
                                onClick={() => useConversation.setState((state) => ({ progress: { ...state.progress, review: undefined } }))}
                            >
                                <X className="size-3.5" />
                            </button>
                        </div>
                        <div hidden={stacked && !visionOpen}>
                            <img
                                className="mx-auto mt-1 aspect-[2/1] max-h-[20dvh] w-full rounded-lg object-contain"
                                width={1024}
                                height={512}
                                src={'data:image/png;base64,' + visibleReview.png}
                                alt={iteration ? 'Eight simulation frames sent for review in chronological order' : 'Two CAD views sent for review'}
                            />
                            {iteration && (
                                <p className="mt-2 h-[min(10dvh,4rem)] overflow-auto break-words leading-relaxed">{visibleReview.findings || 'Waiting for observations…'}</p>
                            )}
                        </div>
                    </section>
                )}
                {iterations.isError && (iteration || checksReady) && (
                    <button type="button" onClick={() => void iterations.refetch()} className="w-full p-3 text-caption">
                        Checks unavailable · Retry
                    </button>
                )}
                {checks && experiment && checks.objectives.length > 0 && (
                    <Requirements
                        key={iteration ?? experiment}
                        objectives={checks.objectives}
                        current={current}
                        previous={checks.items[index - 1]}
                        live={liveTime !== undefined}
                        playable={!!query.data && loaded === query.data && liveTime === undefined}
                    />
                )}
            </div>
            {iteration && experiment && checks && <IterationPicker experiment={experiment} iteration={iteration} {...checks} />}
            {model &&
                (liveTime === undefined && query.data && loaded === query.data ? (
                    <PlaybackControls />
                ) : (
                    <section aria-label="CAD preview" className="flex items-center justify-between border-t px-4 h-11 text-caption text-muted-foreground">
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

export function PlaybackControls() {

    const { playing, time, speed, duration } = useSimulation();

    return (
        <section aria-label="Simulation" className="@container shrink-0 border-t select-none tabular-nums">
            <div className="flex h-11 items-center gap-1 px-2">
                <TooltipGroup>
                    <Tool label={playing ? 'Pause' : 'Play'} onClick={playback.toggle} className="text-foreground">
                        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                    </Tool>
                    <Tool label="Reset" onClick={playback.reset}>
                        <RotateCcw />
                    </Tool>
                </TooltipGroup>
                <div className="flex min-w-0 flex-1 items-center px-1">
                    <Slider
                        size="compact"
                        className="!mb-0"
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
                <div className="shrink-0">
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

function revealFailure(node: HTMLDivElement | null) {

    node?.scrollIntoView({ block: 'nearest' });
}

function Requirements({
    objectives,
    current,
    previous,
    live,
    playable,
}: {
    objectives: readonly Objective[];
    current?: Iteration;
    previous?: Iteration;
    live: boolean;
    playable: boolean;
}) {

    const [opened, setOpened] = useState<string>();

    const [compare, setCompare] = useState(false);

    const model = useAssembly((state) => state.model);

    const result = useSimulation((state) => state.result);

    const highlight = useAssembly((state) => state.select);

    const evaluation = live ? undefined : current?.evaluation;

    const [expanded, setExpanded] = useState(() => !current || (globalThis.matchMedia?.('(min-width: 1240px)').matches ?? true));

    const status = evaluation ? 'Measured checks passed' : live ? 'Running…' : 'Target';

    const failed = evaluation && !evaluation.passed ? evaluation.failures.length : 0;

    return (
        <section aria-label="Requirements" className="px-3.5 py-2.5 text-caption">
            <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="flex items-center justify-between w-full rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
            >
                <span className="flex items-center gap-1">
                    {evaluation ? 'Requirements' : 'Frozen checks'}
                    <ChevronDown className={expanded ? 'size-3.5 rotate-180' : 'size-3.5'} />
                </span>
                <span>{failed ? failed + ' failed' : expanded ? status : objectives.length + ' checks'}</span>
            </button>
            <div hidden={!expanded} className="mt-1.5 max-h-[min(22dvh,10rem)] overflow-auto">
                {previous && evaluation && (
                    <button
                        type="button"
                        aria-pressed={compare}
                        className="mb-1 rounded px-1 py-1 text-muted-foreground hover:bg-hover aria-pressed:bg-hover aria-pressed:text-foreground"
                        onClick={() => setCompare(!compare)}
                    >
                        {compare ? 'Hide comparison' : 'Compare with previous'}
                    </button>
                )}
                {objectives.map((o) => {

                    const metric = evaluation?.metrics.find((m) => m.metric === o.metric && m.unit === o.unit);

                    const failure = evaluation && !evaluation.passed ? evaluation.failures.find((f) => f.objectiveId === o.id) : undefined;

                    const name = o.metric.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

                    const target = (o.operator === 'atLeast' ? '≥ ' : '≤ ') + formatValue(o.target, o.unit);

                    const prior = previous?.evaluation.metrics.find((m) => m.metric === o.metric && m.unit === o.unit);

                    const time = failure?.time ?? (result ? result.config.steps * result.config.timeStep : undefined);

                    const ids = failure?.parts?.length ? failure.parts : [result?.binding?.part ?? result?.config.trackPartId];

                    const parts = ids.filter((id): id is string => !!id && !!model?.parts.some((p) => p.id === id));

                    const row = (
                        <>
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
                        </>
                    );

                    return (
                        <div key={o.id} className="tabular-nums">
                            {failure ? (
                                <button
                                    type="button"
                                    aria-expanded={opened === o.id}
                                    className="flex min-h-7 w-full items-center gap-2 rounded text-left whitespace-nowrap hover:bg-hover"
                                    onClick={() => {

                                        if (opened === o.id) {

                                            setOpened(undefined);

                                            return;
                                        }

                                        setOpened(o.id);

                                        if (playable && time !== undefined) {

                                            playback.inspect(time);

                                            if (parts[0]) highlight(parts[0]);
                                        }
                                    }}
                                >
                                    {row}
                                    <ChevronDown className={opened === o.id ? 'size-3 rotate-180' : 'size-3'} />
                                </button>
                            ) : (
                                <div className="flex min-h-7 items-center gap-2 whitespace-nowrap">{row}</div>
                            )}
                            {compare && evaluation && previous && (
                                <div className="pb-1 text-right text-muted-foreground">
                                    Previous {prior ? formatValue(prior.value, prior.unit) : '—'}
                                    {prior && metric && (
                                        <span className="ml-2">
                                            Change {metric.value > prior.value ? '+' : ''}
                                            {formatValue(metric.value - prior.value, o.unit)}
                                        </span>
                                    )}
                                </div>
                            )}
                            {failure && opened === o.id && (
                                <div ref={revealFailure} className="mb-1 rounded-lg bg-hover p-2 leading-relaxed">
                                    <p className="break-words">{failure.reason}</p>
                                    {playable && time !== undefined && (
                                        <div className="mt-1 flex flex-wrap items-center gap-2">
                                            <button type="button" className="underline underline-offset-2" onClick={() => playback.inspect(time)}>
                                                {failure.time === undefined ? 'Replay end' : 'Checked at'} {time.toFixed(2)} s
                                            </button>
                                            {failure.phase && <span>{failure.phase}</span>}
                                            {parts.map((id) => (
                                                <button type="button" key={id} className="max-w-full truncate rounded border px-1.5 hover:bg-hover" onClick={() => highlight(id)}>
                                                    {id}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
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
        <div className="flex items-center justify-between border-t px-2 h-10 text-caption">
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
