import { useEffect, useId, useRef } from 'react';
import { ChevronRight } from 'lucide-react';

import type { ConnectionStatus, ProviderId, ProviderOption } from '@repo/types';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge, type BadgeColor } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect } from '../model/connection';
import { leadTool, toolBadge, toolState } from '../model/problems';

import { ProviderProblem } from './ProviderProblem';
import { ToolPanel } from './ToolPanel';

function badgeFor(status: ConnectionStatus, option: ProviderOption): { label: string; color: BadgeColor } | undefined {

    if (status.provider === option.id && status.source === 'own') return status.ready ? { label: 'In use', color: 'green' } : { label: 'Needs attention', color: 'amber' };

    if (option.needs === 'sign-in') return toolBadge(toolState(status, option));

    return option.recommended ? { label: 'Recommended', color: 'gray' } : undefined;
}

interface RowProps {
    option: ProviderOption;
    badge?: { label: string; color: BadgeColor };
    index: number;
    registerItem: ReturnType<typeof useFluidHover>['registerItem'];
    onOpen: () => void;
}

function Row({ option, badge, index, registerItem, onOpen }: RowProps) {

    const ref = useRef<HTMLButtonElement>(null);

    useRegisterFluidHoverItem(registerItem, index, ref);

    return (
        <li>
            <button
                ref={ref}
                type="button"
                data-provider={option.id}
                onClick={onOpen}
                className="relative flex min-h-13 w-full items-center gap-3 rounded-lg px-3 py-2 text-left outline-none transition-colors duration-80 focus-visible:ring-1 focus-visible:ring-(--focus-ring) active:bg-active"
            >
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className={cn('truncate text-foreground', typeClass('body'))}>{option.name}</span>
                    <span className={cn('line-clamp-2 text-pretty text-muted-foreground', typeClass('caption'))}>{option.detail}</span>
                </span>
                {badge && (
                    <Badge variant="ghost" size="compact" color={badge.color} className="shrink-0">
                        {badge.label}
                    </Badge>
                )}
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-muted-foreground" />
            </button>
        </li>
    );
}

interface ListProps {
    title: string;
    options: readonly ProviderOption[];
    status: ConnectionStatus;
    onOpen: (id: ProviderId) => void;
}

function ProviderList({ title, options, status, onOpen }: ListProps) {

    const heading = useId();

    const list = useRef<HTMLUListElement>(null);

    const hover = useFluidHover(list, { axis: 'y' });

    if (!options.length) return null;

    return (
        <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-1">
            <h2 id={heading} className={cn('text-muted-foreground', typeClass('caption'))}>
                {title}
            </h2>
            {/* The names stand in line with the heading, the highlight reaches past them. */}
            <ul ref={list} className="relative -mx-3 flex flex-col" {...hover.handlers}>
                <FluidHoverHighlight hover={hover} className="rounded-lg" />
                {options.map((option, index) => (
                    <Row key={option.id} option={option} badge={badgeFor(status, option)} index={index} registerItem={hover.registerItem} onOpen={() => onOpen(option.id)} />
                ))}
            </ul>
        </section>
    );
}

/** The way in without any AI. Apart from the others, because it only plays a script. */
function DemoLine({ status, option, onConnected }: { status: ConnectionStatus; option: ProviderOption; onConnected?: () => void }) {

    const { connect, connecting, problem, failure } = useConnect(onConnected);

    const current = status.provider === 'demo';

    return (
        <section aria-label={option.name} className="flex flex-col gap-3 border-t border-border pt-4">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p className={cn('min-w-0 flex-1 basis-56 text-pretty text-muted-foreground', typeClass('body'))}>
                    {current
                        ? 'The demo is on. It plays a script, no AI is used.'
                        : 'No account or key at hand? The demo plays a script, so you can see how it works without any AI.'}
                </p>
                {!current && (
                    <Button variant="secondary" loading={connecting} onClick={() => connect('demo')}>
                        Look around first
                    </Button>
                )}
            </div>
            {problem && <ProviderProblem problem={problem} />}
            {failure && <FieldError errors={[{ message: failure }]} />}
        </section>
    );
}

interface ProviderPickerProps {
    status: ConnectionStatus;
    /** The provider somebody came back from, which gets the focus. */
    from?: ProviderId;
    onOpen: (id: ProviderId) => void;
    onConnected?: () => void;
}

/** All providers: the recommended tool with its live state, then keys, then what runs on this computer, and the demo apart from them. */
export function ProviderPicker({ status, from, onOpen, onConnected }: ProviderPickerProps) {

    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {

        if (from) root.current?.querySelector<HTMLElement>(`[data-provider="${from}"]`)?.focus();
    }, [from]);

    const { options } = status;

    const lead = leadTool(options);

    // Once it is in use and well, what stands above the list says the same.
    const settled = lead && status.source === 'own' && status.provider === lead.id && toolState(status, lead).state === 'ready';

    const demo = options.find((option) => option.id === 'demo');

    return (
        <div ref={root} className="@container flex min-w-0 flex-col gap-6">
            {lead && !settled && (
                <div className="rounded-xl p-4 shadow-[0_0_0_1px_var(--border)]">
                    <ToolPanel status={status} option={lead} onConnected={onConnected} />
                </div>
            )}
            <div className="grid min-w-0 gap-x-10 gap-y-6 @2xl:grid-cols-2">
                <ProviderList title="With an API key" options={options.filter(({ needs }) => needs === 'key')} status={status} onOpen={onOpen} />
                <ProviderList
                    title="On this computer"
                    options={options.filter((option) => option !== lead && (option.needs === 'sign-in' || option.needs === 'address'))}
                    status={status}
                    onOpen={onOpen}
                />
            </div>
            {demo && <DemoLine status={status} option={demo} onConnected={onConnected} />}
        </div>
    );
}
