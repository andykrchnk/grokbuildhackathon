import { useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { ArrowRight, Film, KeyRound, Package, RotateCw } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import {
    openDesignResult,
    stopPrompt,
    useAgentAuth,
    useConversation,
    useRestorePreview,
    useSendPrompt,
    type ChatTurn,
    type DesignResult,
    type ToolStep,
} from '@/features/send-prompt';
import { fontWeights } from '@/shared/lib/font-weight';
import type { IconName } from '@/shared/lib/icon-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge, type BadgeColor } from '@/shared/ui/badge';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle, type BannerStatus } from '@/shared/ui/banner';
import { Card, CardAction, CardButton, CardContent, CardDescription, CardFooter, CardGroup, CardHeader, CardTitle } from '@/shared/ui/card';
import { ChatMessage } from '@/shared/ui/chat-message';
import { CodeBlock } from '@/shared/ui/code-block';
import { InputMessage, type QueuedMessage } from '@/shared/ui/input-message';
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem } from '@/shared/ui/message-scroller';
import { ThinkingStep, ThinkingStepDetails, ThinkingSteps, ThinkingStepsContent, ThinkingStepsHeader } from '@/shared/ui/thinking-steps';

import { Markdown } from './Markdown';

const toolCopy: Record<string, { label: string; icon: IconName }> = {
    read_file: { label: 'Read a file', icon: 'file' },
    Read: { label: 'Read a file', icon: 'file' },
    Write: { label: 'Write a file', icon: 'pencil' },
    Edit: { label: 'Edit a file', icon: 'pencil' },
    Bash: { label: 'Run a command', icon: 'play' },
    Grep: { label: 'Search the workspace', icon: 'search' },
    Search: { label: 'Search the workspace', icon: 'search' },
};

const suggestions = [
    'Build a motorized vehicle that travels 5 metres in 3 seconds without tipping over',
    'Design a pendulum with a fixed support, a hinged rod and a steel bob released from 30 degrees',
    'Build a 100 mm cube with a 40 mm through hole',
];

const changes = ['Explain how this design works', 'Reduce the weight while keeping the dimensions'];

type Phase = ReturnType<typeof useConversation.getState>['phase'];

function describeTool(name: string) {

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

function ResultCard({ result }: { result: DesignResult }) {

    const current = useAssembly((state) => state.model?.revision === result.revision);

    const open = () => openDesignResult(result);

    const meta = [result.artifact && { icon: Film, text: result.artifact }, result.recording && { icon: Package, text: result.recording }].filter(
        (item): item is { icon: typeof Film; text: string } => Boolean(item),
    );

    return (
        <CardGroup border="outlined" className="w-full">
            <Card onClick={current ? open : undefined} label={'Open ' + result.title + ', ' + result.name + ' in the viewport'}>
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
                {current && (
                    <CardFooter>
                        <CardButton variant="secondary" icon={ArrowRight} iconPosition="end" onClick={open}>
                            Open in viewport
                        </CardButton>
                    </CardFooter>
                )}
            </Card>
        </CardGroup>
    );
}

function AgentSetup({ auth }: { auth: ReturnType<typeof useAgentAuth> }) {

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

function EmptyState({ auth }: { auth: ReturnType<typeof useAgentAuth> }) {

    const model = useAssembly((state) => state.model);

    return (
        <div className="flex min-w-0 flex-col gap-6 pt-1">
            <AgentSetup auth={auth} />
            <div className="flex flex-col gap-1.5">
                <p className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                    {model?.assembly.name ?? 'No runs yet'}
                </p>
                <p className="text-pretty text-muted-foreground">
                    {model ? model.parts.map((part) => part.name).join(' · ') : 'Describe what you want to build. Your design will appear in the viewport.'}
                </p>
            </div>
        </div>
    );
}

const statusCopy: Record<'live' | 'error', { label: string; color: BadgeColor }> = {
    live: { label: 'Running', color: 'blue' },
    error: { label: 'Failed', color: 'red' },
};

function AgentStatus({ phase }: { phase: Phase }) {

    // Idle is the resting state and needs no label: only a running or failed run is shown.
    const key = phase === 'submitted' || phase === 'streaming' ? 'live' : phase === 'error' ? 'error' : null;

    if (!key) return null;

    const status = statusCopy[key];

    return (
        <span role="status" className="ml-auto font-sans">
            <Badge variant="ghost" color={status.color} size="compact" className="text-muted-foreground">
                {status.label}
            </Badge>
        </span>
    );
}

function AssistantTurn({ turn, live }: { turn: ChatTurn; live: boolean }) {

    const waiting = live && !turn.text && turn.tools.length === 0;

    const showResult = turn.result && (turn.text || turn.tools.length > 0 || !live);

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
            </div>
        </ChatMessage>
    );
}

export function AgentPanel() {

    const [value, setValue] = useState('');

    const [queue, setQueue] = useState<QueuedMessage[]>([]);

    useRestorePreview();

    const hasDesign = useAssembly((state) => !!state.model);

    const sendPrompt = useSendPrompt();

    const auth = useAgentAuth();

    const { turns, phase, notice } = useConversation();

    const live = phase === 'submitted' || phase === 'streaming';

    const history = turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);

    const blocked = auth.blocked;

    const placeholder =
        auth.blocker?.code === 'cli_missing'
            ? 'Install Grok CLI to start…'
            : auth.blocker?.code === 'provider_disabled'
              ? 'Enable the Grok provider to start…'
              : auth.needsLogin
                ? 'Authorize Grok CLI to start…'
                : hasDesign
                  ? 'Describe a design change…'
                  : 'Describe what you want to build…';

    return (
        <aside className="flex h-full min-h-0 flex-col border-l bg-panel [--lh-body:22px] [--lh-caption:18px] [--lh-subtitle:22px]">
            <h2 className="flex h-11 shrink-0 items-center border-b px-4">
                Agent
                <AgentStatus phase={phase} />
            </h2>
            <MessageScroller className="min-h-0 flex-1" viewportClassName="px-4 pb-4" label="Agent runs">
                <MessageScrollerContent aria-busy={live} className="gap-8 py-5">
                    {turns.length === 0 && <EmptyState auth={auth} />}
                    {turns.length > 0 && blocked && <AgentSetup auth={auth} />}
                    <AnimatePresence initial={false}>
                        {turns.map((turn) => (
                            <MessageScrollerItem key={turn.id} anchor={turn.role === 'user'}>
                                {turn.role === 'user' ? (
                                    <ChatMessage from="user">{turn.text}</ChatMessage>
                                ) : (
                                    <AssistantTurn turn={turn} live={live && turn.id === turns.at(-1)?.id} />
                                )}
                            </MessageScrollerItem>
                        ))}
                    </AnimatePresence>
                    {notice &&
                        (phase === 'error' ? (
                            <Banner status="error" size="compact" role="alert">
                                <BannerTitle>Run failed</BannerTitle>
                                <BannerDescription>{notice}</BannerDescription>
                            </Banner>
                        ) : (
                            <p className={cn('text-muted-foreground', typeClass('caption'))}>{notice}</p>
                        ))}
                </MessageScrollerContent>
                <MessageScrollerButton />
            </MessageScroller>
            <div className="shrink-0 px-3 pb-3">
                <InputMessage
                    value={value}
                    onValueChange={setValue}
                    history={history}
                    queue={queue}
                    onQueueChange={setQueue}
                    suggestions={turns.length === 0 && !blocked ? (hasDesign ? changes : suggestions) : undefined}
                    status={live ? phase : phase === 'error' ? 'error' : 'idle'}
                    placeholder={placeholder}
                    sendLabel="Start run"
                    onStop={() => void stopPrompt()}
                    onSend={(text) => {

                        if (auth.needsLogin) {

                            auth.connect();

                            return;
                        }

                        if (blocked) return;

                        setValue('');
                        sendPrompt({ text });
                    }}
                />
            </div>
        </aside>
    );
}
