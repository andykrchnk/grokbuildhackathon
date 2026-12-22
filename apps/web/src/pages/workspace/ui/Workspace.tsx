import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useSearch } from '@tanstack/react-router';
import { useAnimate } from 'motion/react';

import type { DesignRecord } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { DesignError, useDesign, useExperimentPreview } from '@/entities/workspace';
import { useConversation, useDesignConversation } from '@/features/send-prompt';
import { spring } from '@/shared/lib/springs';
import { AgentDock } from '@/widgets/agent-panel';
import { AssemblyWindow } from '@/widgets/assembly-tree';
import { SimulationTimeline } from '@/widgets/simulation-timeline';
import { CanvasTools, ProjectBar } from '@/widgets/toolbar';
import { Viewport } from '@/widgets/viewport';

import { DesignUnavailable } from './DesignUnavailable';

// The canvas fills the screen and every tool floats over it:
//   top-left    project pill (brand, project switcher)
//   top-center  canvas tools (grid, focus, reset, assembly, theme)
//   top-right   Assembly window, draggable, position remembered
//   bottom      the agent's bar, centered
//   left        the bar moves here with the conversation above it while that is
//               open, and the model moves into the space beside them
//   bottom-left simulation card, beside the bar while there is room for both
// Under 1240px the simulation card stacks above the closed bar; under 960px the
// conversation opens above the centered bar, the Assembly window docks under
// the top bar and the gizmo moves to the top-left.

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

/** An element's height, for as long as it is on the page. */
function useHeight() {

    const [height, setHeight] = useState(0);

    const ref = useCallback((element: HTMLElement | null) => {

        if (!element) return;

        const observer = new ResizeObserver(() => setHeight(element.offsetHeight));

        observer.observe(element);

        return () => observer.disconnect();
    }, []);

    return [ref, height] as const;
}

/** Edges shared by everything that floats over the canvas, and the room between two of them. */
const EDGE = 12;

const GAP = 8;

/** The top bar with the edge above it. */
const TOP = 52;

const ASSEMBLY_WIDTH = 272;

type CardPlace = 'corner' | 'beside' | 'above' | 'away';

/**
 * Keeps one simulation card for every layout, so its playback goes on when the layout
 * changes. The bar crosses its way, so it does not slide: it fades out and in again there.
 */
function SimulationCard({
    replayId,
    place,
    center,
    left,
    onHeight,
}: {
    replayId?: string;
    place: CardPlace;
    center: string;
    left: number;
    onHeight: (element: HTMLElement | null) => void;
}) {

    const [scope, animate] = useAnimate<HTMLDivElement>();

    const [shown, setShown] = useState(place);

    useEffect(() => {

        let current = true;

        const fade = animate(scope.current, { opacity: shown === place ? 1 : 0 }, shown === place ? spring.moderate : spring.fast.exit);

        if (shown !== place) void fade.then(() => current && setShown(place));

        return () => {

            current = false;
            fade.stop();
        };
    }, [animate, place, scope, shown]);

    const styles: Record<CardPlace, CSSProperties> = {
        corner: { position: 'absolute', bottom: 0, left: 0, width: 336 },
        beside: { position: 'absolute', bottom: 0, left, width: 336 },
        above: { width: center, marginInline: 'auto' },
        away: { display: 'none' },
    };

    return (
        <div ref={scope} className="pointer-events-auto" style={styles[shown]}>
            <div ref={onHeight}>
                <SimulationTimeline experimentId={replayId} stacked={place === 'above'} />
            </div>
        </div>
    );
}

/** A design's workspace, or the saved result of one experiment; the route shows the home page without either. */
export function Workspace() {

    const { design: designId, experiment } = useSearch({ from: '/' });

    const design = useDesign(designId);

    if (!designId) return experiment ? <ReplayWorkspace experimentId={experiment} /> : null;

    // A project someone deleted is gone, even when this page still holds a copy.
    const gone = design.error instanceof DesignError && design.error.kind === 'not-found';

    if (design.isError && (gone || !design.data)) return <DesignUnavailable error={design.error} onRetry={() => void design.refetch()} />;

    // While a design loads the canvas stays mounted; the agent bar shows its loading state.
    return <DesignWorkspace design={design.data} />;
}

/** The model and measurements an experiment ended with, without a conversation. */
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

    const active = useConversation((state) => state.experimentId);

    const experimentId = replayId ?? active ?? design?.experimentId;

    const compact = useMedia(compactQuery);

    const stacked = useMedia(stackedQuery);

    const [grid, setGrid] = useState(true);

    const [wideAssembly, setWideAssembly] = useRememberedFlag(assemblyKey, true);

    const [compactAssembly, setCompactAssembly] = useState(false);

    const [chat, setChat] = useState(false);

    // Without a model the window has nothing to list, so it waits for one unless it is asked for.
    const hasModel = useAssembly((state) => Boolean(state.model));

    const [showEmpty, setShowEmpty] = useState(false);

    const assembly = compact ? compactAssembly : hasModel ? wideAssembly : showEmpty;

    // The open conversation stands at the left edge, so the model stays in view.
    const side = chat && !compact;

    const sideWidth = stacked ? 384 : 440;

    // The bar in the middle. Wide, it fits between the timeline card and the gizmo.
    // Stacked, it stays clear of the 272 px Assembly window on either side
    // (2 × (272 + 12)). Compact, the window docks under the top bar instead.
    const center = compact ? 'min(520px, 100%)' : stacked ? 'min(520px, 100% - 568px)' : 'min(520px, 100% - 696px)';

    const above = stacked && !chat;

    const [card, cardHeight] = useHeight();

    const [dockHeight, setDockHeight] = useState(0);

    // What the model has to stay clear of: the conversation and the Assembly window beside
    // it, or the top bar and everything that stands on the lower edge in the middle.
    const inset = side
        ? { left: EDGE + sideWidth, right: assembly ? EDGE + ASSEMBLY_WIDTH : 0 }
        : { top: TOP, bottom: EDGE + dockHeight + (above && cardHeight > 0 ? cardHeight + GAP : 0) };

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
            <Viewport experimentId={experimentId} grid={grid} gizmo={compact ? 'top-left' : 'bottom-right'} inset={inset} />

            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2 min-[960px]:grid min-[960px]:grid-cols-[1fr_auto_1fr]">
                <div className="pointer-events-auto flex min-w-0">
                    <ProjectBar replay={Boolean(replayId)} />
                </div>
                <div className="pointer-events-auto flex shrink-0">
                    <CanvasTools grid={grid} onGrid={() => setGrid(!grid)} assembly={assembly} onAssembly={() => showAssembly(!assembly)} />
                </div>
            </div>

            <AssemblyWindow open={assembly} onOpenChange={showAssembly} compact={compact} />

            <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-col gap-2">
                <SimulationCard
                    replayId={replayId}
                    place={side ? 'beside' : chat ? 'away' : stacked ? 'above' : 'corner'}
                    center={center}
                    left={sideWidth + EDGE}
                    onHeight={card}
                />
                {!replayId && (
                    <AgentDock
                        key={design?.id}
                        designId={design?.id}
                        open={chat}
                        onOpenChange={showChat}
                        compact={compact}
                        side={side}
                        widths={{ center, side: sideWidth + 'px' }}
                        onHeight={setDockHeight}
                    />
                )}
            </div>
        </main>
    );
}
