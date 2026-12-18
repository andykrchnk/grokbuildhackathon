import { ArrowRight, Film, KeyRound, Package, RotateCw } from 'lucide-react';

import { openDesignResult, useAgentAuth, type ChatTurn, type DesignResult, type ToolStep } from '@/features/send-prompt';
import { fontWeights } from '@/shared/lib/font-weight';
import type { IconName } from '@/shared/lib/icon-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle, type BannerStatus } from '@/shared/ui/banner';
import { Card, CardAction, CardButton, CardContent, CardDescription, CardFooter, CardGroup, CardHeader, CardTitle } from '@/shared/ui/card';
import { ChatMessage } from '@/shared/ui/chat-message';
import { CodeBlock } from '@/shared/ui/code-block';
import { Skeleton } from '@/shared/ui/skeleton';
import { ThinkingStep, ThinkingStepDetails, ThinkingSteps, ThinkingStepsContent, ThinkingStepsHeader } from '@/shared/ui/thinking-steps';

import { Markdown } from './Markdown';

// The pieces of a conversation: tool steps, result cards, the Grok setup
// banner, the empty state and the loading placeholder. The dock composes them.
const toolCopy: Record<string, { label: string; icon: IconName }> = {
    read_file: { label: 'Read a file', icon: 'file' },
    Read: { label: 'Read a file', icon: 'file' },
    Write: { label: 'Write a file', icon: 'pencil' },
    Edit: { label: 'Edit a file', icon: 'pencil' },
    Bash: { label: 'Run a command', icon: 'play' },
    Grep: { label: 'Search the workspace', icon: 'search' },
    Search: { label: 'Search the workspace', icon: 'search' },
};

export const suggestions = [
    'Lighten the driven gear further',
    'Raise the reduction ratio to 3:1',
    'Add an idler so the output turns the same way',
    'Explain how this gear pair works',
];

export function describeTool(name: string) {

    return toolCopy[name] ?? { label: name.replace(/[_-]+/g, ' '), icon: 'dot' as const };
}

function ToolDetails({ step }: { step: ToolStep }) {

    return (
        <>
            {step.files && step.files.length > 0 && <ThinkingStepDetails summary="File changes" details={step.files} />}
            {step.command && (
                <ThinkingStepDetails summary="Command">
                    <CodeBlock className="not-typeset" code={step.command} language="bash" title="Command" wrap maxHeight={120} />
                </ThinkingStepDetails>
            )}
            {step.arguments && (
                <ThinkingStepDetails summary="Arguments">
                    <CodeBlock className="not-typeset" code={step.arguments} language="text" title="Arguments" wrap maxHeight={140} />
                </ThinkingStepDetails>
            )}
            {step.result && (
                <ThinkingStepDetails summary="Result">
                    <CodeBlock className="not-typeset" code={step.result} language="text" title="Result" wrap maxHeight={140} />
                </ThinkingStepDetails>
            )}
        </>
    );
}

export function ResultCard({ result }: { result: DesignResult }) {

    const open = () => openDesignResult(result);

    const meta = [result.artifact && { icon: Film, text: result.artifact }, result.recording && { icon: Package, text: result.recording }].filter(
        (item): item is { icon: typeof Film; text: string } => Boolean(item),
    );

    return (
        <CardGroup border="outlined" className="w-full">
            <Card onClick={open} label={'Open ' + result.title + ', ' + result.name + ' in the viewport'}>
                <CardHeader>
                    <CardTitle>{result.name}</CardTitle>
                    <CardAction>
                        <Badge variant="dot" color="blue" size="compact">
                            {result.title}
                        </Badge>
                    </CardAction>
                    <CardDescription>{result.summary}</CardDescription>
                </CardHeader>
                {meta.length > 0 && (
                    <CardContent className="flex flex-col gap-1.5">
                        {meta.map(({ icon: Icon, text }) => (
                            <span key={text} className={cn('flex min-w-0 items-center gap-2 text-muted-foreground', typeClass('caption'))}>
                                <Icon className="size-3.5 shrink-0" />
                                <span className="truncate font-mono">{text}</span>
                            </span>
                        ))}
                    </CardContent>
                )}
                <CardFooter>
                    <CardButton variant="secondary" icon={ArrowRight} iconPosition="end" onClick={open}>
                        Open in viewport
                    </CardButton>
                </CardFooter>
            </Card>
        </CardGroup>
    );
}

export function AgentSetup({ auth }: { auth: ReturnType<typeof useAgentAuth> }) {

    const blocker = auth.blocker;

    if (!blocker && !auth.error) return null;

    const canAuthorize = blocker?.code === 'not_signed_in';

    const canRecheck = blocker?.code === 'cli_missing' || blocker?.code === 'provider_disabled';

    const status: BannerStatus = !blocker ? 'error' : canAuthorize && !auth.error ? 'info' : 'warning';

    const detail = canAuthorize && auth.waiting && !auth.error ? 'Finish sign-in in the browser, then return here.' : (blocker?.detail ?? auth.error);

    return (
        <div className="flex flex-col gap-3">
            <Banner status={status} size="compact" role={status === 'error' ? 'alert' : 'status'}>
                <BannerTitle>{blocker?.title ?? 'Grok chat is unavailable'}</BannerTitle>
                <BannerDescription>
                    {detail}
                    {blocker && auth.error && !canRecheck ? ' ' + auth.error : ''}
                </BannerDescription>
                {(canAuthorize || canRecheck || blocker?.docsUrl) && (
                    <BannerActions>
                        {canAuthorize && (
                            <BannerAction variant="primary" leadingIcon={KeyRound} disabled={auth.connecting} aria-busy={auth.connecting || undefined} onClick={auth.connect}>
                                {auth.waiting ? 'Waiting for sign-in…' : auth.connecting ? 'Opening sign-in…' : 'Authorize Grok CLI'}
                            </BannerAction>
                        )}
                        {canRecheck && (
                            <BannerAction variant="secondary" leadingIcon={RotateCw} onClick={() => void auth.refresh()}>
                                Check again
                            </BannerAction>
                        )}
                        {blocker?.docsUrl && (
                            <BannerAction variant="ghost" href={blocker.docsUrl} external>
                                Install docs
                            </BannerAction>
                        )}
                    </BannerActions>
                )}
            </Banner>
            {blocker?.steps && blocker.steps.length > 0 && <CodeBlock code={blocker.steps.join('\n')} language="bash" title="Setup steps" wrap />}
        </div>
    );
}

export function EmptyState({ auth }: { auth: ReturnType<typeof useAgentAuth> }) {

    return (
        <div className="flex min-w-0 flex-col gap-6 pt-1">
            <AgentSetup auth={auth} />
            <div className="flex flex-col gap-1.5">
                <p className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                    No runs yet
                </p>
                <p className="text-pretty text-muted-foreground">
                    Describe a change to the assembly{auth.blocked ? '' : ', or pick a suggestion under the composer'}. Each run edits the design, simulates it and adds an
                    iteration you can open.
                </p>
            </div>
        </div>
    );
}

export function AssistantTurn({ turn, live }: { turn: ChatTurn; live: boolean }) {

    const waiting = live && !turn.text && turn.tools.length === 0;

    const showResult = turn.result && (turn.text || turn.tools.length > 0 || !live);

    const ended = live ? undefined : turn.status === 'failed' ? 'Run failed.' : turn.status === 'cancelled' ? 'Stopped.' : undefined;

    const steps = turn.tools.length === 1 ? '1 step' : turn.tools.length + ' steps';

    return (
        <ChatMessage from="assistant" className="w-full max-w-full">
            <div className="flex w-full flex-col gap-4">
                {waiting && (
                    <ThinkingSteps running className="w-full">
                        <ThinkingStepsHeader>Starting run</ThinkingStepsHeader>
                    </ThinkingSteps>
                )}
                {turn.tools.length > 0 && (
                    <ThinkingSteps running={live} className="w-full">
                        <ThinkingStepsHeader meta={steps}>{live ? 'Running' : 'Ran'}</ThinkingStepsHeader>
                        <ThinkingStepsContent>
                            {turn.tools.map((step, index) => {

                                const copy = describeTool(step.tool);

                                return (
                                    <ThinkingStep
                                        key={step.callId}
                                        icon={copy.icon}
                                        label={copy.label}
                                        meta={step.status === 'active' ? 'Running' : step.status === 'error' ? 'Failed' : 'Done'}
                                        status={step.status === 'active' ? 'active' : step.status === 'error' ? 'error' : 'complete'}
                                        isLast={index === turn.tools.length - 1}
                                    >
                                        <ToolDetails step={step} />
                                    </ThinkingStep>
                                );
                            })}
                        </ThinkingStepsContent>
                    </ThinkingSteps>
                )}
                {turn.text && <Markdown text={turn.text} />}
                {showResult && turn.result && <ResultCard result={turn.result} />}
                {ended && <p className={cn('text-muted-foreground', typeClass('caption'))}>{ended}</p>}
            </div>
        </ChatMessage>
    );
}

export function HistoryLoading() {

    return (
        <div aria-hidden className="flex flex-col gap-8">
            <Skeleton className="ml-auto h-9 w-3/5 bg-hover" />
            <div className="flex flex-col gap-2">
                <Skeleton className="h-4 w-full bg-hover" />
                <Skeleton className="h-4 w-4/5 bg-hover" />
                <Skeleton className="h-4 w-2/5 bg-hover" />
            </div>
        </div>
    );
}
