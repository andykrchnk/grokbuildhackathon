import { formatNumber, type StressOutcome } from '@/entities/stress';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { badgeColors } from '@/shared/ui/badge';
import { Tooltip } from '@/shared/ui/tooltip';

import type { ReactNode } from 'react';

/** Green for a pass, red for a fail, amber for figures that are only a rough guide. */
export const outcomeColors = { pass: 'green', fail: 'red', rough: 'amber' } as const satisfies Record<StressOutcome, keyof typeof badgeColors>;

export const when = (time: string) => new Date(time).toLocaleString('en', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** A multiple of the loads, fine enough that a load a little above the set one does not read as the same. */
export const multiple = (times: number) => '×' + formatNumber(times);

/** A measurement with its unit a step quieter, so the number is read first. */
export function Amount({ value, unit, className }: { value: string; unit?: string; className?: string }) {

    return (
        <span className={cn('whitespace-nowrap font-mono tabular-nums text-foreground', className)}>
            {value}
            {unit && <span className={cn('text-muted-foreground', typeClass('caption', 'compact'))}> {unit}</span>}
        </span>
    );
}

/** A small state dot. What it means always stands beside it in words. */
export function Dot({ outcome, className }: { outcome?: StressOutcome; className?: string }) {

    return (
        <span
            aria-hidden
            className={cn('size-1.5 shrink-0 rounded-full', className)}
            style={{ background: outcome ? badgeColors[outcomeColors[outcome]] : 'var(--muted-foreground)' }}
        />
    );
}

export function Heading({ children, className }: { children: ReactNode; className?: string }) {

    return (
        <h3 className={cn('text-foreground', typeClass('body', 'compact'), className)} style={{ fontVariationSettings: fontWeights.semibold }}>
            {children}
        </h3>
    );
}

export function Note({ children, className }: { children: ReactNode; className?: string }) {

    return <p className={cn('text-pretty text-muted-foreground', typeClass('caption', 'compact'), className)}>{children}</p>;
}

/** A name with a plain explanation on hover and focus. */
export function Term({ children, hint, className }: { children: string; hint: string; className?: string }) {

    return (
        <Tooltip content={<span className="block max-w-56 text-pretty">{hint}</span>} side="top">
            <button type="button" className={cn('w-fit max-w-full cursor-help truncate rounded-sm text-left text-muted-foreground', typeClass('caption'), className)}>
                {children}
            </button>
        </Tooltip>
    );
}

/** One setting: its name on the left, its control on the right. */
export function Setting({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {

    return (
        <div className="grid min-h-7 grid-cols-[minmax(0,1fr)_204px] items-center gap-2">
            <label htmlFor={htmlFor} className={cn('truncate text-muted-foreground', typeClass('body', 'compact'))}>
                {label}
            </label>
            {children}
        </div>
    );
}
