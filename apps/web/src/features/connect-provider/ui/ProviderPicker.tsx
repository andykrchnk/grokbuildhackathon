import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import type { ConnectionStatus, ProviderId, ProviderOption } from '@repo/types';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { env } from '@/shared/config/env';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge, type BadgeColor } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect } from '../model/connection';
import { groupProviders } from '../model/groups';
import { leadTool, toolBadge, toolState } from '../model/problems';

import { ProviderProblem } from './ProviderProblem';
import { ToolPanel } from './ToolPanel';

const TRY_IT = 'https://github.com/andykrchnk/grokbuildhackathon#try-it';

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
                    {/* The state stands on the line of the name, so the text below it has the whole width. */}
                    <span className="flex min-w-0 items-center justify-between gap-3">
                        <span className={cn('truncate text-foreground', typeClass('body'))}>{option.name}</span>
                        {badge && (
                            <Badge variant="ghost" size="compact" color={badge.color} className="shrink-0">
                                {badge.label}
                            </Badge>
                        )}
                    </span>
                    <span className={cn('text-pretty text-muted-foreground', typeClass('caption'))}>{option.detail}</span>
                </span>
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-muted-foreground" />
            </button>
        </li>
    );
}

interface ListProps {
    options: readonly ProviderOption[];
    status: ConnectionStatus;
    onOpen: (id: ProviderId) => void;
}

function ProviderList({ options, status, onOpen }: ListProps) {

    const list = useRef<HTMLUListElement>(null);

    const hover = useFluidHover(list, { axis: 'y' });

    return (
        // The names stand in line with the heading, the highlight reaches past them.
        <ul ref={list} className="relative -mx-3 flex flex-col" {...hover.handlers}>
            <FluidHoverHighlight hover={hover} className="rounded-lg" />
            {options.map((option, index) => (
                <Row key={option.id} option={option} badge={badgeFor(status, option)} index={index} registerItem={hover.registerItem} onOpen={() => onOpen(option.id)} />
            ))}
        </ul>
    );
}

interface GroupProps extends ListProps {
    title?: string;
    /** Stands above the list, inside the group. */
    children?: ReactNode;
}

function Group({ title, options, status, onOpen, children }: GroupProps) {

    const heading = useId();

    if (!children && !options.length) return null;

    const list = options.length > 0 && <ProviderList options={options} status={status} onOpen={onOpen} />;

    if (!title) return list;

    return (
        <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-1">
            <h2 id={heading} className={cn('text-muted-foreground', typeClass('caption'))}>
                {title}
            </h2>
            {children}
            {list}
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

/** All providers by what they need: command line tools with the recommended one first and in full, API keys, an own server, and the demo apart from them. */
export function ProviderPicker({ status, from, onOpen, onConnected }: ProviderPickerProps) {

    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {

        if (from) root.current?.querySelector<HTMLElement>(`[data-provider="${from}"]`)?.focus();
    }, [from]);

    const lead = leadTool(status.options);

    // Once it is in use and well, what stands above the list says the same.
    const settled = lead && status.source === 'own' && status.provider === lead.id && toolState(status, lead).state === 'ready';

    const { tools, keys, servers, hasToolsElsewhere } = groupProviders(status);

    const demo = status.options.find((option) => option.id === 'demo');

    return (
        <div ref={root} className="@container flex min-w-0 flex-col gap-6">
            <div className="grid min-w-0 gap-x-10 gap-y-6 @2xl:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-3">
                    <Group title={tools.title} options={tools.options.filter((option) => option !== lead)} status={status} onOpen={onOpen}>
                        {lead && !settled && (
                            <div className="my-1 rounded-xl p-4 shadow-[0_0_0_1px_var(--border)]">
                                <ToolPanel status={status} option={lead} onConnected={onConnected} />
                            </div>
                        )}
                    </Group>
                    {hasToolsElsewhere && (
                        <p className={cn('text-pretty text-muted-foreground', typeClass('caption'))}>
                            Claude Code, Codex and Antigravity work when you{' '}
                            <a
                                href={TRY_IT}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded-sm text-foreground underline decoration-border underline-offset-4 outline-none hover:decoration-current focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
                            >
                                run {env.VITE_APP_NAME} on your own computer
                            </a>
                            . Here, use an API key of theirs.
                        </p>
                    )}
                </div>
                <div className="flex min-w-0 flex-col gap-6">
                    <Group {...keys} status={status} onOpen={onOpen} />
                    <Group {...servers} status={status} onOpen={onOpen} />
                </div>
            </div>
            {demo && <DemoLine status={status} option={demo} onConnected={onConnected} />}
        </div>
    );
}
