import { useRef } from 'react';
import { FlaskConical, Layers, Plus, TrendingUp, Wrench, X, type LucideIcon } from 'lucide-react';

import type { Suggestion } from '@repo/types';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { Tool } from '@/shared/components/tool';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Skeleton } from '@/shared/ui/skeleton';
import { Tooltip } from '@/shared/ui/tooltip';

// Directions for someone who does not know what to ask for next. Two rows of two, each cut
// to one line, so the block has one height while it loads and whatever the titles say; on a
// short or narrow screen they become one row that scrolls sideways.

const kinds: Record<Suggestion['kind'], LucideIcon> = { improve: TrendingUp, extend: Plus, test: FlaskConical, fix: Wrench, material: Layers };

const grid = 'grid grid-cols-2 gap-1.5 cramped:flex cramped:overflow-x-auto scrollbar-hide scroll-fade-x p-px';

const cell = 'h-7 min-w-0 rounded-lg cramped:max-w-60 cramped:shrink-0 pointer-coarse:h-9';

interface DirectionProps {
    item: Suggestion;
    index: number;
    /** Takes the whole row, as the last of an odd number. */
    wide: boolean;
    registerItem: ReturnType<typeof useFluidHover>['registerItem'];
    onPick: (item: Suggestion) => void;
}

function Direction({ item, index, wide, registerItem, onPick }: DirectionProps) {

    const ref = useRef<HTMLButtonElement>(null);

    useRegisterFluidHoverItem(registerItem, index, ref);

    const Icon = kinds[item.kind];

    return (
        <Tooltip content={item.prompt} side="top" delayDuration={400} hoverable={false} className="max-w-80 text-pretty [text-box:normal]! py-1.5! text-left">
            <button
                ref={ref}
                type="button"
                aria-description={item.prompt}
                onClick={() => onPick(item)}
                className={cn(
                    cell,
                    wide && 'col-span-2',
                    'relative flex items-center gap-1.5 px-2 text-left text-foreground shadow-[0_0_0_1px_var(--border)] outline-none transition-colors duration-80 focus-visible:ring-1 focus-visible:ring-(--focus-ring) active:bg-active',
                    typeClass('caption'),
                )}
            >
                <Icon size={14} strokeWidth={1.5} aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{item.title}</span>
            </button>
        </Tooltip>
    );
}

interface WhereNextProps {
    title: string;
    items: readonly Suggestion[];
    loading: boolean;
    onPick: (item: Suggestion) => void;
    onHide: () => void;
}

export function WhereNext({ title, items, loading, onPick, onHide }: WhereNextProps) {

    const list = useRef<HTMLDivElement>(null);

    const hover = useFluidHover(list, { axis: 'xy', gapClick: false, followScroll: true });

    return (
        <section aria-label={title} aria-busy={loading} className="flex flex-col gap-1 px-1.5 pb-1.5 cramped:flex-row-reverse cramped:items-center">
            <div className="flex h-6 shrink-0 items-center justify-between pointer-coarse:h-9">
                <h3 className={cn('text-muted-foreground cramped:sr-only', typeClass('caption'))}>{title}</h3>
                <Tool label="Hide suggestions" size="icon-compact" className="-mr-1 size-6 text-muted-foreground pointer-coarse:size-9" onClick={onHide}>
                    <X />
                </Tool>
            </div>
            {loading ? (
                <div aria-hidden className={cn(grid, 'min-w-0 flex-1')}>
                    {[0, 1, 2, 3].map((index) => (
                        <Skeleton key={index} className={cn(cell, 'bg-hover cramped:w-40')} />
                    ))}
                </div>
            ) : (
                <div ref={list} className={cn(grid, 'relative min-w-0 flex-1')} {...hover.handlers}>
                    <FluidHoverHighlight hover={hover} className="rounded-lg" />
                    {items.map((item, index) => (
                        <Direction
                            key={item.prompt}
                            item={item}
                            index={index}
                            wide={items.length % 2 === 1 && index === items.length - 1}
                            registerItem={hover.registerItem}
                            onPick={onPick}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}
