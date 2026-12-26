import { useLayoutEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Pause, Play, RotateCcw, X } from 'lucide-react';

import { useConversation, type Review } from '@/features/send-prompt';
import type { Iteration, MeasuredParts, Objective } from '@repo/types';
import { savedId, useAssembly } from '@/entities/assembly';
import {
    DESIGN_HISTORY_KEY,
    useSimulation,
    groupChecks,
    isSameCheck,
    playback,
    history,
    replay,
    revisionPreview,
    simulate,
    SimulationBusyError,
    StalePreviewError,
    speeds,
} from '@/entities/simulation';
import { Tool } from '@/shared/components/tool';
import { Elevated } from '@/shared/lib/elevated';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { badgeColors } from '@/shared/ui/badge';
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
 * Retry or Reload when the run cannot load), then the transport. Over either
 * is the history of saved designs. Above them stand what the reviewer looks at
 * and the design's requirements, as soon as there are any. Narrow (the 336px bottom-left card) the
 * transport stacks into two rows on shared edges; from 520px it is one row.
 */
export function SimulationTimeline({ experimentId, stacked = false, className }: { experimentId?: string; stacked?: boolean; className?: string }) {

    const model = useAssembly((state) => state.model);

    const experiment = useConversation((state) => experimentId ?? state.experimentId);

    const checksReady = useConversation((state) => state.progress.checksReady);

    const announced = useConversation((state) => state.progress.checks);

    const review = useConversation((state) => state.progress.review);

    const reviewing = useConversation((state) => state.progress.stage === 'Reviewing');

    const iteration = model?.iterationId;

    const shownReview = review && review.iterationId === iteration ? review : undefined;

    // The reviewer judges the motion, so it plays while they do.
    const autoReplay = reviewing && shownReview?.iterationId ? shownReview.requestId : undefined;

    const saved = useAssembly((state) => state.latest);

    const iterations = useQuery({
        queryKey: [...DESIGN_HISTORY_KEY, experiment, savedId(saved), Boolean(checksReady), announced],
        enabled: Boolean(experiment),
        queryFn: ({ signal }) => history(experiment ?? '', signal),
        // The list stays while a new version is added to it.
        placeholderData: (previous, last) => (last?.queryKey[1] === experiment ? previous : undefined),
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

    const at = checks?.items.findIndex((entry) => entry.id === iteration) ?? -1;

    const current = checks?.items[at];

    // A tested design keeps the targets it was judged by, also after the user changed them.
    const objectives = current?.objectives ?? checks?.objectives ?? [];

    const measured = current?.objectives ? current.measured : checks?.measured;

    const unavailable = iterations.isError && Boolean(iteration || checksReady);

    if (!model && !objectives.length && !unavailable) return null;

    const playable = query.data && loaded === query.data && liveTime === undefined;

    return (
        <section aria-label="Simulation" className={cn('select-none tabular-nums', className)}>
            <h2 className="sr-only">Simulation timeline</h2>
            <Elevated offset={2} shadowLevel={4} className="glass @container rounded-xl p-1.5">
                {(shownReview || unavailable || objectives.length > 0) && (
                    <div className={cn('-mx-1.5 max-h-[max(6rem,calc(100dvh-17rem))] overflow-y-auto px-1.5', model && 'mb-1.5 border-b pb-1.5')}>
                        {shownReview && <AgentVision review={shownReview} reviewing={reviewing} stacked={stacked} />}
                        {unavailable && (
                            <div className={cn('flex h-7 items-center justify-between gap-3 pl-1.5', typeClass('caption'))}>
                                <span className="text-muted-foreground">Checks unavailable</span>
                                <Button size="compact" variant="secondary" className={item} onClick={() => void iterations.refetch()}>
                                    Retry
                                </Button>
                            </div>
                        )}
                        {objectives.length > 0 && (
                            <Requirements
                                key={iteration ?? experiment}
                                objectives={objectives}
                                measured={measured}
                                current={current}
                                previous={checks?.items[at - 1]}
                                live={liveTime !== undefined}
                                playable={Boolean(playable)}
                                stacked={stacked}
                            />
                        )}
                    </div>
                )}
                {experiment && iterations.data && liveTime === undefined && savedId(model) && <DesignHistory experiment={experiment} {...iterations.data} />}
                {!model ? null : playable ? (
                    <PlaybackControls />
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
                                <span className="text-muted-foreground">{query.error instanceof SimulationBusyError ? 'Simulation busy' : 'Simulation unavailable'}</span>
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

/** The picture the reviewing agent looks at, with what it says about it. */
function AgentVision({ review, reviewing, stacked }: { review: Review; reviewing: boolean; stacked: boolean }) {

    const [open, setOpen] = useState(!stacked);

    return (
        <section aria-label="Agent vision" className={cn('px-1.5 pb-1.5', typeClass('caption'))}>
            <div className="flex h-7 items-center gap-2">
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                    className="flex items-center gap-1 rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
                >
                    Agent vision
                    <ChevronDown aria-hidden className={cn('size-3.5', open && 'rotate-180')} />
                </button>
                <span className="text-muted-foreground">{reviewing ? (review.observing ? 'Reviewing motion…' : 'Reviewing…') : 'Reviewed'}</span>
                <Tool
                    label="Dismiss agent vision"
                    size="icon-compact"
                    className={cn(item, 'ml-auto')}
                    onClick={() => useConversation.setState((state) => ({ progress: { ...state.progress, review: undefined } }))}
                >
                    <X />
                </Tool>
            </div>
            <div hidden={!open}>
                <img
                    className="mx-auto mt-1 aspect-[2/1] max-h-[20dvh] w-full rounded-md object-contain"
                    width={1024}
                    height={512}
                    src={'data:image/png;base64,' + review.png}
                    alt={review.iterationId ? 'Eight simulation frames sent for review in chronological order' : 'Two views of the design sent for review'}
                />
                {review.iterationId && <p className="mt-1.5 h-[min(10dvh,4rem)] overflow-auto break-words text-pretty">{review.findings || 'Waiting for observations…'}</p>}
            </div>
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

function formatValue(value: number, unit: string) {

    return Number(value.toFixed(3)) + (unit === 'deg' ? '°' : ' ' + unit);
}

/** Brings the reason of a failed check into view when it opens. */
function revealFailure(node: HTMLDivElement | null) {

    node?.scrollIntoView({ block: 'nearest' });
}

/** What the design has to meet: the targets before a run, then what was measured. A failed check opens with its reason and moment. */
function Requirements({
    objectives,
    measured,
    current,
    previous,
    live,
    playable,
    stacked,
}: {
    objectives: readonly Objective[];
    measured?: MeasuredParts;
    current?: Iteration;
    previous?: Iteration;
    live: boolean;
    playable: boolean;
    stacked: boolean;
}) {

    const [opened, setOpened] = useState<string>();

    const [compare, setCompare] = useState(false);

    const model = useAssembly((state) => state.model);

    const result = useSimulation((state) => state.result);

    const highlight = useAssembly((state) => state.select);

    const evaluation = live ? undefined : current?.evaluation;

    const names = useMemo(() => new Map(model?.assembly.groups.flatMap((group) => group.components).map(({ id, name }) => [id, name])), [model]);

    // A reviewer can have found the measured part under another ID than the one planned before there was a design.
    const groups = groupChecks(objectives, measured && ((playable && result?.binding) || measured), names);

    const [expanded, setExpanded] = useState(() => !current || !stacked);

    const status = evaluation ? 'Measured checks passed' : live ? 'Running…' : 'Target';

    const failed = evaluation && !evaluation.passed ? evaluation.failures.length : 0;

    return (
        <section aria-label="Requirements" className={cn('px-1.5 py-1', typeClass('caption'))}>
            <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="flex items-center justify-between w-full rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
            >
                <span className="flex items-center gap-1">
                    Requirements
                    <ChevronDown className={expanded ? 'size-3.5 rotate-180' : 'size-3.5'} />
                </span>
                <span>{failed ? failed + ' failed' : expanded ? status : objectives.length + ' checks'}</span>
            </button>
            <div hidden={!expanded} className="mt-1.5 max-h-[min(22dvh,11rem)] overflow-auto">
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
                {groups.map(({ about, objectives }) => (
                    <div key={about ?? ''} role="group" aria-label={about}>
                        {about && <p className="truncate pt-1 text-muted-foreground">{about}</p>}
                        {objectives.map((o) => {

                            const metric = evaluation?.metrics.find((m) => m.metric === o.metric && m.unit === o.unit);

                            const failure = evaluation && !evaluation.passed ? evaluation.failures.find((f) => f.objectiveId === o.id) : undefined;

                            const name = o.metric.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

                            const target = (o.operator === 'atLeast' ? '≥ ' : '≤ ') + formatValue(o.target, o.unit);

                            const prior = isSameCheck(o.metric, current?.measured, previous?.measured)
                                ? previous?.evaluation.metrics.find((m) => m.metric === o.metric && m.unit === o.unit)
                                : undefined;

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
                                                        <button
                                                            type="button"
                                                            key={id}
                                                            className="max-w-full truncate rounded border px-1.5 hover:bg-hover"
                                                            onClick={() => highlight(id)}
                                                        >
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
                ))}
            </div>
        </section>
    );
}

/** Stands for the design as it is now when the history does not hold it. */
const EDITED = 'edited';

const moment = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Everything the design has been, oldest first: tested iterations and the versions no check was run on. */
function DesignHistory({ experiment, items, versions }: { experiment: string } & Awaited<ReturnType<typeof history>>) {

    const number = (index: number) => String(index + 1).padStart(2, '0');

    const entries = [
        ...items.map(({ id, createdAt, evaluation, unmeasured }, index) => ({
            id,
            createdAt,
            label: 'Iteration ' + number(index) + ' · ' + (evaluation.passed ? (unmeasured ? 'Partial' : 'Passed') : 'Failed'),
        })),
        ...versions.map(({ id, createdAt }, index) => ({ id, createdAt, label: 'Version ' + number(index) + ' · ' + moment.format(new Date(createdAt)) })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const shown = useAssembly((state) => savedId(state.model));

    const latest = useAssembly((state) => state.latest);

    const current = entries.find((entry) => entry.id === shown);

    // A new material is no version of its own until the next run.
    const edited = latest && !entries.some((entry) => entry.id === savedId(latest));

    const change = useMutation({
        mutationFn: async (id: string) => (latest && (id === EDITED || id === savedId(latest)) ? latest : revisionPreview(experiment, id)),
        onSuccess: (model) => {

            if (useAssembly.getState().latest === latest) useAssembly.getState().inspect(model);
        },
    });

    if (!entries.length || (!current && !edited)) return null;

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
                        <SelectTrigger aria-label="Design history" variant="borderless" className={cn(item, 'min-w-0 px-1.5')} />
                        <SelectContent className="min-w-56">
                            {entries.map((entry, index) => (
                                <SelectItem index={index} key={entry.id} value={entry.id}>
                                    {entry.label}
                                </SelectItem>
                            ))}
                            {edited && (
                                <SelectItem index={entries.length} value={EDITED}>
                                    Current design · not tested yet
                                </SelectItem>
                            )}
                        </SelectContent>
                    </Select>
                </div>
                {change.isError && (
                    <span role="alert" className="min-w-0 flex-1 truncate pr-1.5 text-right text-muted-foreground">
                        Could not load this version
                    </span>
                )}
            </div>
        </div>
    );
}
