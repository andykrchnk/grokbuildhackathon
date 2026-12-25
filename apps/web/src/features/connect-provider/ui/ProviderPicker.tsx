import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import type { ConnectionStatus, ProviderId, ProviderOption } from '@repo/types';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { env } from '@/shared/config/env';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect } from '../model/connection';
import { groupProviders, teamOptions } from '../model/groups';
import { leadTool, otherFor, placeOfLead, providerBadge, type StateBadge } from '../model/problems';

import { ProviderProblem } from './ProviderProblem';
import { ToolPanel } from './ToolPanel';

const TRY_IT = 'https://github.com/andykrchnk/grokbuildhackathon#try-it';

interface RowProps {
    option: ProviderOption;
    badge?: StateBadge;
    /** A press chooses it, and there is nothing more to see. */
    final: boolean;
    index: number;
    registerItem: ReturnType<typeof useFluidHover>['registerItem'];
    onOpen: () => void;
}

function Row({ option, badge, final, index, registerItem, onOpen }: RowProps) {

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
                {/* Keeps its room, so the states of all rows stand in one line. */}
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden className={cn('shrink-0 text-muted-foreground', final && 'invisible')} />
            </button>
        </li>
    );
}

interface ListProps {
    options: readonly ProviderOption[];
    status: ConnectionStatus;
    /** For agents of a team, so one that is connected and works is chosen right here. The others show what they need. */
    team: boolean;
    onOpen: (id: ProviderId) => void;
    onConnected: (id: ProviderId) => void;
}

function ProviderList({ options, status, team, onOpen, onConnected }: ListProps) {

    const list = useRef<HTMLUListElement>(null);

    const hover = useFluidHover(list, { axis: 'y' });

    return (
        // The names stand in line with the heading, the highlight reaches past them.
        <ul ref={list} className="relative -mx-3 flex flex-col" {...hover.handlers}>
            <FluidHoverHighlight hover={hover} className="rounded-lg" />
            {options.map((option, index) => {

                const joined = team && otherFor(status, option.id, { team })?.ready === true;

                return (
                    <Row
                        key={option.id}
                        option={option}
                        badge={providerBadge(status, option, { team })}
                        final={joined}
                        index={index}
                        registerItem={hover.registerItem}
                        onOpen={() => (joined ? onConnected : onOpen)(option.id)}
                    />
                );
            })}
        </ul>
    );
}

interface GroupProps extends ListProps {
    title?: string;
    /** Stands above the list, inside the group. */
    children?: ReactNode;
}

function Group({ title, children, ...list }: GroupProps) {

    const heading = useId();

    if (!children && !list.options.length) return null;

    const rows = list.options.length > 0 && <ProviderList {...list} />;

    if (!title) return rows;

    return (
        <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-1">
            <h2 id={heading} className={cn('text-muted-foreground', typeClass('caption'))}>
                {title}
            </h2>
            {children}
            {rows}
        </section>
    );
}

/** The way in without any AI. Apart from the others, because it only plays a script. */
function DemoLine({ status, option, onConnected }: { status: ConnectionStatus; option: ProviderOption; onConnected: () => void }) {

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
                    <Button variant="secondary" loading={connecting} onClick={() => connect({ provider: 'demo' })}>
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
    /** Offers only what agents of a team can run on beside the provider in use, which stays. */
    team?: boolean;
    /** The provider somebody came back from, which gets the focus. */
    from?: ProviderId;
    onOpen: (id: ProviderId) => void;
    onConnected?: (id: ProviderId) => void;
}

/** All providers by what they need: command line tools with the recommended one first and in full, API keys, an own server, and the demo apart from them. */
export function ProviderPicker({ status, team = false, from, onOpen, onConnected = () => undefined }: ProviderPickerProps) {

    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {

        if (from) root.current?.querySelector<HTMLElement>(`[data-provider="${from}"]`)?.focus();
    }, [from]);

    const options = team ? teamOptions(status) : status.options;

    const lead = leadTool(options);

    const place = lead && placeOfLead(status, lead, { team });

    const { tools, keys, servers, hasToolsElsewhere } = groupProviders({ place: status.place, options });

    const demo = options.find((option) => option.id === 'demo');

    const list = { status, team, onOpen, onConnected };

    if (!options.length) return <p className={cn('text-pretty text-muted-foreground', typeClass('body'))}>No other AI can join a team here.</p>;

    return (
        <div ref={root} className="@container flex min-w-0 flex-col gap-6">
            <div className="grid min-w-0 gap-x-10 gap-y-6 @2xl:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-3">
                    <Group title={tools.title} options={tools.options.filter((option) => option !== lead || place === 'row')} {...list}>
                        {lead && place === 'panel' && (
                            <div className="my-1 rounded-xl p-4 shadow-[0_0_0_1px_var(--border)]">
                                <ToolPanel status={status} option={lead} team={team} onConnected={() => onConnected(lead.id)} />
                            </div>
                        )}
                    </Group>
                    {/* Not all of them can join a team, and whoever is here has an AI already. */}
                    {hasToolsElsewhere && !team && (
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
                    <Group {...keys} {...list} />
                    <Group {...servers} {...list} />
                </div>
            </div>
            {demo && <DemoLine status={status} option={demo} onConnected={() => onConnected(demo.id)} />}
        </div>
    );
}
