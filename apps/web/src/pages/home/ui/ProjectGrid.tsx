import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';

import type { DesignRecord } from '@repo/types';
import { useExperimentPreview } from '@/entities/workspace';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { isOwnEvent, useFluidHover } from '@/shared/hooks/use-fluid-hover';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { KeyCap } from '@/shared/lib/key-cap';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Skeleton } from '@/shared/ui/skeleton';

import { useSeen } from '../lib/in-view';
import { renderThumbnail } from '../lib/thumbnail';
import { formatEdited, formatExact, useNow } from '../lib/time';

import { Blueprint } from './Blueprint';
import { Stage } from './Stage';

export interface ProjectGridHandle {
    /** Moves focus into the grid, onto its first card. */
    focusFirst: () => void;
}

/** The responsive track every card grid on this page shares. */
export const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,15.5rem),1fr))] gap-3 sm:gap-4';

/** How many cards share the first row, read from the laid-out grid. */
function columnsOf(cards: (HTMLElement | null)[]) {

    const top = cards[0]?.offsetTop;

    let count = 0;

    for (const card of cards) {

        if (!card || card.offsetTop !== top) break;
        count++;
    }

    return Math.max(1, count);
}

type Shown = { kind: 'model'; src: string; parts: number } | { kind: 'sketch'; label: string } | { kind: 'pending' };

/** What a card's preview well shows, fetched and rendered once it nears the viewport. */
function usePreview(design: DesignRecord, seen: boolean): Shown {

    const preview = useExperimentPreview(design.experimentId, { version: design.updatedAt, enabled: seen });

    const [src, setSrc] = useState<{ key: string; url: string } | null>(null);

    const key = `${design.experimentId}:${design.updatedAt}`;

    const model = preview.data;

    useEffect(() => {

        if (!model) return;

        let live = true;

        renderThumbnail(key, model).then(
            (url) => live && setSrc({ key, url }),
            () => live && setSrc(null),
        );

        return () => {

            live = false;
        };
    }, [key, model]);

    if (!design.experimentId) return { kind: 'sketch', label: 'Draft' };

    if (model && src?.key === key) return { kind: 'model', src: src.url, parts: model.parts.length };

    if (preview.isError || model === null) return { kind: 'sketch', label: preview.isError ? 'Preview unavailable' : 'No model yet' };

    return { kind: 'pending' };
}

/** The rendered model, fading in once decoded so it never pops in half-drawn. */
function Thumb({ src }: { src: string }) {

    const [loaded, setLoaded] = useState(false);

    return (
        <img
            src={src}
            alt=""
            draggable={false}
            onLoad={() => setLoaded(true)}
            className={cn(
                'absolute inset-0 size-full object-contain p-2 transition-[opacity,scale] duration-300 ease-out group-hover/card:scale-[1.035] motion-reduce:transition-opacity',
                loaded ? 'opacity-100' : 'opacity-0',
            )}
        />
    );
}

function ProjectCard({
    design,
    now,
    tabbable,
    onOpen,
    onFocus,
    register,
}: {
    design: DesignRecord;
    now: number;
    tabbable: boolean;
    onOpen: () => void;
    onFocus: () => void;
    register: (element: HTMLButtonElement | null) => void;
}) {

    const ref = useRef<HTMLButtonElement>(null);

    const seen = useSeen(ref);

    const shown = usePreview(design, seen);

    const label = shown.kind === 'model' ? (shown.parts === 1 ? '1 part' : `${shown.parts} parts`) : shown.kind === 'sketch' ? shown.label : 'Experiment linked';

    return (
        <Elevated offset={2} shadowLevel={2} className="h-full rounded-xl">
            <button
                ref={(element) => {

                    ref.current = element;
                    register(element);
                }}
                type="button"
                tabIndex={tabbable ? 0 : -1}
                className="group/card flex h-full w-full scroll-mt-16 scroll-mb-3 flex-col rounded-xl p-1 text-left outline-none focus-visible:ring-[1.5px] focus-visible:ring-(--focus-ring)"
                onFocus={onFocus}
                onClick={onOpen}
            >
                <Stage>
                    {shown.kind === 'model' ? (
                        <Thumb src={shown.src} />
                    ) : shown.kind === 'sketch' ? (
                        <Blueprint
                            seed={design.id}
                            className="absolute inset-0 size-full p-3 transition-transform duration-300 ease-out group-hover/card:scale-[1.035] motion-reduce:transition-none"
                        />
                    ) : (
                        <Skeleton className="absolute inset-x-[22%] inset-y-[20%] rounded-lg" />
                    )}
                </Stage>
                <span className="flex min-w-0 flex-col gap-1 px-2 pt-2.5 pb-1.5">
                    <span className={cn('truncate text-foreground', typeClass('subtitle'))} style={{ fontVariationSettings: fontWeights.normal }}>
                        {design.name}
                    </span>
                    <span className="flex min-w-0 items-center justify-between gap-3">
                        <Badge variant="ghost" size="compact" color={shown.kind === 'model' ? 'accent' : 'gray'} className="text-muted-foreground">
                            {label}
                        </Badge>
                        <time dateTime={design.updatedAt} title={formatExact(design.updatedAt)} className={cn('shrink-0 tabular-nums text-muted-foreground', typeClass('caption'))}>
                            {formatEdited(design.updatedAt, now)}
                        </time>
                    </span>
                </span>
            </button>
        </Elevated>
    );
}

const MOVES: Record<string, (index: number, last: number, columns: number) => number> = {
    ArrowRight: (index, last) => Math.min(last, index + 1),
    ArrowLeft: (index) => Math.max(0, index - 1),
    ArrowDown: (index, last, columns) => (index + columns <= last ? index + columns : index),
    ArrowUp: (index, _, columns) => (index - columns >= 0 ? index - columns : index),
    Home: () => 0,
    End: (_, last) => last,
};

/**
 * Projects as cards, newest edit first, then a Create project tile. One tab
 * stop: arrows move in two dimensions, Home and End jump, Enter opens. A
 * ring glides from card to card under the pointer and follows focus.
 */
export const ProjectGrid = forwardRef<ProjectGridHandle, { designs: DesignRecord[]; onOpen: (designId: string) => void; onCreate?: () => void }>(function ProjectGrid(
    { designs, onOpen, onCreate },
    handle,
) {

    const now = useNow();

    const ref = useRef<HTMLUListElement>(null);

    const cards = useRef<(HTMLButtonElement | null)[]>([]);

    const hover = useFluidHover(ref, { axis: 'xy', gapClick: false });

    const [current, setCurrent] = useState(0);

    const count = designs.length + (onCreate ? 1 : 0);

    const last = count - 1;

    const tabStop = Math.min(current, Math.max(0, last));

    cards.current.length = count;

    useImperativeHandle(handle, () => ({
        focusFirst: () => {

            setCurrent(0);
            cards.current[0]?.focus();
        },
    }));

    function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {

        const move = MOVES[event.key];

        if (!move || event.altKey || event.ctrlKey || event.metaKey || !isOwnEvent(event)) return;

        event.preventDefault();

        const next = move(tabStop, last, columnsOf(cards.current));

        setCurrent(next);
        cards.current[next]?.focus();
    }

    const focus = (index: number) => () => {

        setCurrent(index);
        hover.setActiveIndex(index);
    };

    return (
        <ul
            ref={ref}
            {...hover.handlers}
            aria-label="Projects"
            className={cn('relative', GRID)}
            onKeyDown={onKeyDown}
            onBlur={(event) => {

                if (!event.currentTarget.contains(event.relatedTarget)) hover.setActiveIndex(null);
            }}
        >
            <FluidHoverHighlight hover={hover} className="z-10 rounded-xl bg-transparent ring-1 ring-[color-mix(in_oklab,var(--foreground)_22%,transparent)]" />
            {designs.map((design, index) => (
                <li key={design.id} ref={(element) => hover.registerItem(index, element)} className="min-w-0">
                    <ProjectCard
                        design={design}
                        now={now}
                        tabbable={index === tabStop}
                        register={(element) => {

                            cards.current[index] = element;
                        }}
                        onFocus={focus(index)}
                        onOpen={() => onOpen(design.id)}
                    />
                </li>
            ))}
            {onCreate && (
                <li ref={(element) => hover.registerItem(designs.length, element)} className="min-w-0">
                    <button
                        ref={(element) => {

                            cards.current[designs.length] = element;
                        }}
                        type="button"
                        tabIndex={designs.length === tabStop ? 0 : -1}
                        aria-keyshortcuts="N"
                        className="group/new flex h-full min-h-40 w-full scroll-mt-16 scroll-mb-3 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[color-mix(in_oklab,var(--foreground)_18%,transparent)] text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-[1.5px] focus-visible:ring-(--focus-ring)"
                        onFocus={focus(designs.length)}
                        onClick={onCreate}
                    >
                        <span
                            aria-hidden
                            className="flex size-10 items-center justify-center rounded-full border bg-panel transition-colors duration-150 group-hover/new:text-foreground"
                        >
                            <Plus className="size-4" />
                        </span>
                        <span className="flex items-center gap-2">
                            <span className={typeClass('subtitle')}>Create project</span>
                            <KeyCap aria-hidden className="pointer-coarse:hidden">
                                N
                            </KeyCap>
                        </span>
                    </button>
                </li>
            )}
        </ul>
    );
});
