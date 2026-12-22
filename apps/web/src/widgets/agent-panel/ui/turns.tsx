import { ArrowRight, Film, KeyRound, Package, RotateCw } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { interleave, openDesignResult, useAgentAuth, type ChatTurn, type DesignResult, type ToolStep, type TurnAddition } from '@/features/send-prompt';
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

import { withoutNextPrompt } from '../lib/next-prompt';

import { ActivityLog, type Activity } from './ActivityLog';
import { Markdown } from './Markdown';
import { TeamPanel } from './TeamPanel';

// The pieces of a conversation: replies with their log, result cards, the Grok
// setup banner, the empty state and the loading placeholder. The dock composes
// them.

// Only for replies from before the activity log existed; its entries name themselves.
const toolCopy: Record<string, { label: string; icon: IconName }> = {
    read_file: { label: 'Read a file', icon: 'file' },
    Read: { label: 'Read a file', icon: 'file' },
    write: { label: 'Write a file', icon: 'pencil' },
    Write: { label: 'Write a file', icon: 'pencil' },
    search_replace: { label: 'Edit a file', icon: 'pencil' },
    Edit: { label: 'Edit a file', icon: 'pencil' },
    Bash: { label: 'Run a command', icon: 'play' },
    Grep: { label: 'Search the workspace', icon: 'search' },
    Search: { label: 'Search the workspace', icon: 'search' },
    check_design: { label: 'Check the model', icon: 'search' },
    run_simulation: { label: 'Run the simulation', icon: 'play' },
    set_environment: { label: 'Build the test environment', icon: 'globe' },
    stress_test: { label: 'Stress test a part', icon: 'search' },
    view_design: { label: 'Look at the model', icon: 'file' },
    show_parts: { label: 'Show parts', icon: 'dot' },
};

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

    const blank = useAssembly((state) => !state.model?.parts.length);

    return (
        <div className="flex min-w-0 flex-col gap-6 pt-1">
            <AgentSetup auth={auth} />
            <div className="flex flex-col gap-1.5">
                <p className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                    No runs yet
                </p>
                <p className="text-pretty text-muted-foreground">
                    {blank ? 'Describe what to build' : 'Describe a change to the assembly'}
                    {blank && !auth.blocked ? ', or pick an idea above the composer' : ''}. Each run edits the design, simulates it and adds an iteration you can open.
                </p>
            </div>
        </div>
    );
}

/** What a run that did not finish left behind, and the way on from there. */
function Unfinished({ turn, onContinue }: { turn: ChatTurn; onContinue?: () => void }) {

    // The server's reason already says when a version was saved.
    const saved = turn.kept && !turn.reason ? 'The latest version that builds is saved and shown in the viewport.' : '';

    if (turn.status === 'cancelled' && !turn.kept && !onContinue) return <p className={cn('text-muted-foreground', typeClass('caption'))}>Stopped.</p>;

    return (
        <Banner status={turn.status === 'cancelled' ? 'default' : 'error'} size="compact">
            <BannerTitle>{turn.status === 'cancelled' ? 'You stopped this run' : 'This run did not finish'}</BannerTitle>
            {(turn.reason || saved) && <BannerDescription>{turn.reason ?? saved}</BannerDescription>}
            {onContinue && (
                <BannerActions>
                    <BannerAction variant="secondary" trailingIcon={ArrowRight} onClick={onContinue}>
                        Continue
                    </BannerAction>
                </BannerActions>
            )}
        </Banner>
    );
}

/** What the user wrote to the run while it worked, and whether the agent has it. */
function AddedMessage({ addition, live, last }: { addition: TurnAddition; live: boolean; last: boolean }) {

    const read = addition.after !== undefined;

    // Once the agent went on writing, its reply says that it knows.
    const state = read
        ? live && last
            ? 'Read by the agent'
            : ''
        : addition.sending
          ? 'Sending…'
          : live
            ? 'The agent reads this after its current step'
            : 'Not read before the run ended';

    return (
        <div className="flex flex-col items-end gap-1">
            {/* The stock bubble has the panel's own gray in dark. */}
            <ChatMessage from="user" className="[&>div]:bg-active">
                {addition.text}
            </ChatMessage>
            {state && <p className={cn('text-muted-foreground', typeClass('caption'))}>{state}</p>}
        </div>
    );
}

interface AssistantTurnProps {
    turn: ChatTurn;
    /** Set while this reply's run is live. */
    activity?: Activity;
    /** Picks an unfinished run up again; only the latest reply offers it. */
    onContinue?: () => void;
}

export function AssistantTurn({ turn, activity, onContinue }: AssistantTurnProps) {

    const live = activity !== undefined;

    const pieces = interleave(withoutNextPrompt(turn.text), turn.additions);

    const showResult = turn.result && (turn.text || turn.tools.length > 0 || !live);

    const steps = turn.tools.length === 1 ? '1 step' : turn.tools.length + ' steps';

    // Replies from before the activity log only know their tools.
    const logged = live || Boolean(turn.activity?.length);

    return (
        <ChatMessage from="assistant" className="w-full max-w-full items-stretch">
            <div className="flex w-full flex-col gap-3">
                {logged ? (
                    // Two lines that belong together once the run is over.
                    <div className={cn('flex flex-col', live && 'gap-3')}>
                        <ActivityLog
                            entries={turn.activity ?? []}
                            team={turn.team}
                            activity={activity}
                            status={turn.status}
                            startedAt={turn.startedAt}
                            finishedAt={turn.finishedAt}
                        />
                        {Boolean(turn.team?.length) && <TeamPanel team={turn.team ?? []} activity={turn.activity ?? []} running={live} />}
                    </div>
                ) : (
                    turn.tools.length > 0 && (
                        <ThinkingSteps className="w-full">
                            <ThinkingStepsHeader meta={steps}>Ran</ThinkingStepsHeader>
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
                    )
                )}
                {pieces.map((piece, index) =>
                    piece.kind === 'text' ? (
                        <Markdown key={'text-' + index} text={piece.text} />
                    ) : (
                        <AddedMessage key={piece.addition.id} addition={piece.addition} live={live} last={index === pieces.length - 1} />
                    ),
                )}
                {showResult && turn.result && <ResultCard result={turn.result} />}
                {!live && (turn.status === 'failed' || turn.status === 'cancelled') && <Unfinished turn={turn} onContinue={onContinue} />}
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
