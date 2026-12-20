import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { FolderOpen, CheckCircle2, XCircle, ArrowLeft } from 'lucide-react';

import { TrialRecordingZod, type TrialRecording } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { useSimulation, playback } from '@/entities/simulation';
import { useTrial } from '@/entities/workspace';
import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { Elevated } from '@/shared/lib/elevated';
import { Button } from '@/shared/ui/button';
import { AssemblyWindow } from '@/widgets/assembly-tree';
import { PlaybackControls } from '@/widgets/simulation-timeline';
import { CanvasTools } from '@/widgets/toolbar';
import { Viewport } from '@/widgets/viewport';

type Recording = TrialRecording['recordings'][number];

function ContactForces() {

    const forces = useSimulation(({ time, result }) => result?.frames[Math.floor(time / result.config.timeStep)]?.forces);

    if (!forces || !Object.keys(forces).length) return null;

    return (
        <div className="flex max-h-20 flex-wrap overflow-auto gap-x-4 gap-y-1 px-3 py-2 text-caption">
            {Object.entries(forces).map(([id, force]) => (
                <span key={id} className="truncate text-muted-foreground">
                    {id} <b className="font-mono font-medium text-foreground">{force.toFixed(2)} N</b>
                </span>
            ))}
        </div>
    );
}

function formatMeasurement(value: number, unit?: string) {

    const amount = Number(value.toPrecision(4)).toString();

    return unit ? amount + '\u00a0' + unit : amount;
}

function Evidence({ recording }: { recording: Recording }) {

    const passed = recording.checks.filter((c) => c.passed).length;

    return (
        <>
            <p className="mt-3 text-body font-medium">{recording.summary}</p>
            {recording.diagnosis && <p className="mt-2 whitespace-pre-wrap text-caption leading-relaxed text-muted-foreground">{recording.diagnosis}</p>}
            {recording.checks.length > 0 && (
                <div className="mt-4">
                    <div className="mb-2 flex justify-between text-caption font-medium">
                        <h2>Measured checks</h2>
                        <span>
                            {passed} / {recording.checks.length} passed
                        </span>
                    </div>
                    <div className="flex justify-between text-caption text-muted-foreground">
                        <span>Jump to sample</span>
                        <span>Observed / target</span>
                    </div>
                    {recording.checks.map((check, i) => (
                        <button
                            type="button"
                            className="flex w-full items-center gap-2 border-b py-2 text-left text-caption hover:bg-hover"
                            key={check.id + '-' + i}
                            onClick={() => playback.inspect(check.time)}
                        >
                            {check.passed ? (
                                <CheckCircle2 aria-label="Passed" className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                                <XCircle aria-label="Failed" className="size-4 shrink-0 text-red-600 dark:text-red-400" />
                            )}
                            <span className="min-w-0 flex-1 break-words">
                                {check.id}
                                <span className="block font-mono text-muted-foreground">{check.time.toFixed(2)} s</span>
                            </span>
                            <span className="max-w-[61%] text-right font-mono tabular-nums">
                                {formatMeasurement(check.observed, check.unit)}{' '}
                                <span className="text-muted-foreground">
                                    {check.operator === 'atLeast' ? '≥' : '≤'} {formatMeasurement(check.target, check.unit)}
                                </span>
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}

function TrialPlayer({ trial }: { trial: TrialRecording }) {

    const [index, setIndex] = useState(0);

    const [grid, setGrid] = useState(true);

    const [assembly, setAssembly] = useState(false);

    const recording = trial.recordings[index];

    useLayoutEffect(() => {

        useAssembly.getState().display(recording.design);
        playback.live(null);
        playback.load(recording.simulation);

        return () => {

            playback.load(null);
            useAssembly.getState().display(null);
        };
    }, [recording]);

    return (
        <div className="grid min-h-0 flex-1 grid-rows-[55%_1fr] min-[850px]:grid-cols-[1fr_324px] min-[850px]:grid-rows-1">
            <section className="relative min-h-0 min-w-0">
                <Viewport grid={grid} fixtures={recording.environment.objects} gizmo="top-left" />
                <div className="absolute inset-x-0 top-3 flex justify-center">
                    <CanvasTools grid={grid} onGrid={() => setGrid(!grid)} assembly={assembly} onAssembly={() => setAssembly(!assembly)} />
                </div>
                <AssemblyWindow compact open={assembly} onOpenChange={setAssembly} />
                <Elevated
                    offset={2}
                    shadowLevel={4}
                    className="glass glass-dense absolute bottom-3 left-1/2 w-[min(520px,calc(100%-24px))] -translate-x-1/2 overflow-hidden rounded-2xl"
                >
                    <ContactForces />
                    <PlaybackControls />
                </Elevated>
            </section>
            <aside aria-label="Trial evidence" className="min-h-0 overflow-y-auto border-t bg-background min-[850px]:border-t-0 min-[850px]:border-l">
                <div className="sticky top-0 z-10 border-b bg-background p-4">
                    <label className="flex items-center justify-between text-caption font-medium text-muted-foreground" htmlFor="trial-recording">
                        Recording{' '}
                        <span>
                            {index + 1} of {trial.recordings.length}
                        </span>
                    </label>
                    <select
                        id="trial-recording"
                        className="mt-2 h-9 w-full rounded-lg border bg-background px-2 text-body font-medium"
                        value={index}
                        onChange={(e) => setIndex(Number(e.target.value))}
                    >
                        {trial.recordings.map(({ label }, i) => (
                            <option key={i} value={i}>
                                {label}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="px-4 pb-4 [overflow-wrap:anywhere]">
                    <Evidence recording={recording} />
                </div>
            </aside>
        </div>
    );
}

export function TrialWorkspace({ id }: { id?: string }) {

    const [file, setFile] = useState<{ version: number; data: TrialRecording }>();

    const [error, setError] = useState('');

    const [loading, setLoading] = useState(false);

    const input = useRef<HTMLInputElement>(null);

    const query = useTrial(id);

    const trial = file?.data ?? query.data;

    async function readFile(selected: File) {

        setError('');
        setLoading(true);

        try {

            if (selected.size > 128 * 1024 * 1024) throw new Error('Recording exceeds 128 MB');

            const data: unknown = JSON.parse(await selected.text());

            const parsed = TrialRecordingZod.parse(data);

            setFile((previous) => ({ version: (previous?.version ?? 0) + 1, data: parsed }));
        } catch {

            setError('Choose a valid trial recording JSON file up to 128 MB.');
        } finally {

            setLoading(false);
        }
    }

    return (
        <main className="flex h-dvh flex-col overflow-hidden bg-(--stage) text-foreground">
            <header className="flex min-h-14 items-center gap-3 border-b bg-background px-4">
                <Link to="/" search={{}} aria-label="All projects" className="flex shrink-0 items-center gap-2 text-body font-semibold">
                    <BrandMark size={20} />
                    <span className="max-sm:hidden">{env.VITE_APP_NAME}</span>
                </Link>
                <span className="text-muted-foreground">/</span>
                <h1 className="min-w-0 flex-1 truncate text-body font-medium">{trial?.title ?? 'Trial replay'}</h1>
                <input
                    ref={input}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(event) => {

                        const selected = event.target.files?.[0];

                        event.target.value = '';

                        if (selected) void readFile(selected);
                    }}
                />
                {id && !file && trial && (
                    <Button variant="secondary" size="compact" disabled={query.isFetching} onClick={() => void query.refetch()}>
                        Refresh
                    </Button>
                )}
                <Button variant="secondary" size="compact" leadingIcon={FolderOpen} disabled={loading} onClick={() => input.current?.click()}>
                    {loading ? 'Reading…' : 'Open trial'}
                </Button>
            </header>
            {error && (
                <p className="bg-background px-4 py-2 text-caption text-destructive" role="alert">
                    {error}
                </p>
            )}
            {trial ? (
                <TrialPlayer key={file?.version ?? query.dataUpdatedAt} trial={trial} />
            ) : (
                <div className="m-auto max-w-sm p-5 text-center">
                    {query.isError ? (
                        <>
                            <p role="alert">{query.error.message}</p>
                            <Button className="mt-4" onClick={() => void query.refetch()}>
                                Retry
                            </Button>
                        </>
                    ) : query.isFetching ? (
                        <p role="status">Loading trial…</p>
                    ) : (
                        <>
                            <h2 className="text-title">Open a recorded trial</h2>
                            <p className="mt-2 text-body text-muted-foreground">Use Open trial to select a recording JSON file from your device. It stays in this browser.</p>
                        </>
                    )}
                    <Link to="/" search={{}} className="mt-5 inline-flex items-center gap-2 text-caption">
                        <ArrowLeft className="size-4" />
                        Back to projects
                    </Link>
                </div>
            )}
        </main>
    );
}
