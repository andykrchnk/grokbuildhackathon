import { useLayoutEffect, useCallback, useState, useSyncExternalStore } from 'react';
import { useSearch } from '@tanstack/react-router';

import type { DesignRecord } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { useDesign, useExperimentPreview } from '@/entities/workspace';
import { useConversation, useDesignConversation } from '@/features/send-prompt';
import { cn } from '@/shared/lib/utils';
import { AgentDock } from '@/widgets/agent-panel';
import { AssemblyWindow } from '@/widgets/assembly-tree';
import { SimulationTimeline } from '@/widgets/simulation-timeline';
import { CanvasTools, ProjectBar } from '@/widgets/toolbar';
import { Viewport } from '@/widgets/viewport';

import { TrialWorkspace } from './TrialWorkspace';
import { DesignUnavailable } from './DesignUnavailable';

// The canvas fills the screen and every tool floats over it:
//   top-left    project pill (brand, project switcher)
//   top-center  canvas tools (grid, focus, reset, assembly, theme)
//   top-right   Assembly window, draggable, position remembered
//   bottom      the agent's bar, centered; the conversation opens above it
//   bottom-left simulation card, beside the bar while there is room for both
// Under 1240px the simulation card stacks above the bar; under 960px the
// Assembly window docks under the top bar and the gizmo moves to the top-left.

const compactQuery = '(width < 960px)';

const stackedQuery = '(width < 1240px)';

const assemblyKey = 'axial.assembly.open';

function useMedia(query: string) {

    const subscribe = useCallback(
        (notify: () => void) => {

            const media = window.matchMedia(query);

            media.addEventListener('change', notify);

            return () => media.removeEventListener('change', notify);
        },
        [query],
    );

    return useSyncExternalStore(
        subscribe,
        () => window.matchMedia(query).matches,
        () => false,
    );
}

function useRememberedFlag(key: string, fallback: boolean) {

    const [value, setValue] = useState(() => {

        try {

            const stored = localStorage.getItem(key);

            return stored === null ? fallback : stored === 'true';
        } catch {

            return fallback;
        }
    });

    const update = useCallback(
        (next: boolean) => {

            setValue(next);

            try {

                localStorage.setItem(key, String(next));
            } catch {

                // Remembering the window is a convenience; it still toggles without storage.
            }
        },
        [key],
    );

    return [value, update] as const;
}

/** A design's workspace; the route shows the home page while no design is chosen. */
export function Workspace() {

    const { design: designId, experiment, trial, openTrial } = useSearch({ from: '/' });

    const design = useDesign(designId);

    if (trial || openTrial) return <TrialWorkspace key={trial} id={trial} />;

    if (!designId) return experiment ? <ReplayWorkspace experimentId={experiment} /> : null;

    if (design.isError && !design.data) return <DesignUnavailable error={design.error} onRetry={() => void design.refetch()} />;

    // While a design loads the canvas stays mounted; the agent bar shows its loading state.
    return <DesignWorkspace design={design.data} />;
}

function ReplayWorkspace({ experimentId }: { experimentId: string }) {

    const preview = useExperimentPreview(experimentId);

    useLayoutEffect(() => {

        useAssembly.getState().display(preview.data ?? null);

        return () => useAssembly.getState().display(null);
    }, [preview.data]);

    if (preview.isError || preview.data === null)
        return <DesignUnavailable error={preview.error ?? new Error('No saved model was found for this experiment.')} onRetry={() => void preview.refetch()} />;

    return <DesignWorkspace design={undefined} replayId={experimentId} />;
}

function DesignWorkspace({ design, replayId }: { design: DesignRecord | undefined; replayId?: string }) {

    useDesignConversation(design);

    const activeExperiment = useConversation((state) => state.experimentId);

    const experimentId = replayId ?? activeExperiment ?? design?.experimentId;

    const compact = useMedia(compactQuery);

    const stacked = useMedia(stackedQuery);

    const [grid, setGrid] = useState(true);

    const [wideAssembly, setWideAssembly] = useRememberedFlag(assemblyKey, true);

    const [compactAssembly, setCompactAssembly] = useState(false);

    const [chat, setChat] = useState(false);

    const hasModel = useAssembly((state) => Boolean(state.model));

    const [showEmpty, setShowEmpty] = useState(false);

    const assembly = compact ? compactAssembly : hasModel ? wideAssembly : showEmpty;

    // The bottom column. Wide, it fits between the timeline card and the gizmo.
    // Stacked, it stays clear of the 272 px Assembly window on either side
    // (2 × (272 + 12 + 12)), so the window never covers the open conversation.
    // Compact, the window docks under the top bar instead.
    const column = compact ? 'w-full max-w-130' : stacked ? 'w-full max-w-[min(520px,calc(100vw-592px))]' : 'w-[min(520px,calc(100vw-720px))]';

    // On a narrow screen the docked Assembly panel and the conversation would
    // cover each other, so opening one closes the other.
    const showAssembly = (open: boolean) => {

        if (!compact) return hasModel ? setWideAssembly(open) : setShowEmpty(open);

        setCompactAssembly(open);

        if (open) setChat(false);
    };

    const showChat = (open: boolean) => {

        setChat(open);

        if (open && compact) setCompactAssembly(false);
    };

    return (
        <main className="relative h-dvh overflow-hidden bg-(--stage)">
            <Viewport experimentId={experimentId} grid={grid} gizmo={compact ? 'top-left' : 'bottom-right'} />

            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2 min-[960px]:grid min-[960px]:grid-cols-[1fr_auto_1fr]">
                <div className="pointer-events-auto flex min-w-0">
                    <ProjectBar replay={Boolean(replayId)} />
                </div>
                <div className="pointer-events-auto flex shrink-0">
                    <CanvasTools grid={grid} onGrid={() => setGrid(!grid)} assembly={assembly} onAssembly={() => showAssembly(!assembly)} />
                </div>
            </div>

            <AssemblyWindow open={assembly} onOpenChange={showAssembly} compact={compact} />

            <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-col items-center gap-2">
                <div className={cn('pointer-events-auto min-w-0', stacked ? column : 'absolute bottom-0 left-0 w-84', stacked && chat && 'hidden')}>
                    <SimulationTimeline experimentId={replayId} stacked={stacked} />
                </div>
                {!replayId && <AgentDock open={chat} onOpenChange={showChat} compact={compact} className={column} />}
            </div>
        </main>
    );
}
