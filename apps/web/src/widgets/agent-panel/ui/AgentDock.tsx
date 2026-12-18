import { useEffect, useRef, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronUp, RotateCw } from 'lucide-react';

import { historyKey, retryPrompt, stopPrompt, useAgentAuth, useConversation, useSendPrompt, type ChatTurn, type ToolStep } from '@/features/send-prompt';
import { Tool } from '@/shared/components/tool';
import { Elevated } from '@/shared/lib/elevated';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { badgeColors, type BadgeColor } from '@/shared/ui/badge';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { ChatMessage } from '@/shared/ui/chat-message';
import { InputMessage, type QueuedMessage } from '@/shared/ui/input-message';
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem } from '@/shared/ui/message-scroller';

import { AgentSetup, AssistantTurn, HistoryLoading } from './turns';

// The agent lives in one bar at the bottom of the canvas. Its top row, the run
// strip, names what the agent is doing in a word or two, marked by color, and
// is the control that opens the conversation upward over the canvas. Sending
// a prompt opens it too.

type Auth = ReturnType<typeof useAgentAuth>;

type ConversationState = ReturnType<typeof useConversation.getState>;

/** What the agent is doing, in a word or two, and the color that marks it. */
interface RunStatus {
    word: string;
    color: BadgeColor;
    /** A run is streaming: the dot pulses. */
    live?: boolean;
    /** Step count while running, run count otherwise. */
    meta?: string;
}

const latest = (turns: ChatTurn[], role: ChatTurn['role']) => [...turns].reverse().find((turn) => turn.role === role);

const plural = (count: number, word: string) => (count === 1 ? '1 ' + word : count + ' ' + word + 's');

// The verb for the step the agent is on. Engine commands name their stage, so
// a command reads as building, simulating or evaluating rather than "running".
function stepWord(step: ToolStep | undefined) {

    if (!step) return 'Thinking';

    const command = step.command ?? '';

    if (/simulat/i.test(command)) return 'Simulating';

    if (/evaluat|metric|compare/i.test(command)) return 'Evaluating';

    if (/build|compile|mesh|export/i.test(command)) return 'Building';

    const words: Record<string, string> = { Read: 'Reading', read_file: 'Reading', Write: 'Editing', Edit: 'Editing', Grep: 'Searching', Search: 'Searching', Bash: 'Running' };

    return words[step.tool] ?? 'Working';
}

// Blue while working, green when done, amber when it needs you, red when it
// failed, gray while idle or stopped.
function statusOf(state: ConversationState, auth: Auth): RunStatus {

    const runs = state.turns.filter((turn) => turn.role === 'user').length;

    const meta = runs === 0 ? undefined : plural(runs, 'run');

    const reply = latest(state.turns, 'assistant');

    if (!state.ready) return state.loadError ? { word: 'Unavailable', color: 'red' } : { word: 'Loading', color: 'gray' };

    if (state.progress.stage && (state.phase === 'streaming' || state.phase === 'submitted')) {

        const { stage, attempt } = state.progress;

        return { word: stage, color: 'accent', live: true, meta: attempt && 'Attempt ' + attempt };
    }

    if (state.phase === 'submitted') return { word: 'Starting', color: 'accent', live: true };

    if (state.phase === 'streaming') {

        const tools = reply?.tools ?? [];

        const active = [...tools].reverse().find((step) => step.status === 'active');

        return { word: stepWord(active), color: 'accent', live: true, meta: tools.length === 0 ? undefined : plural(tools.length, 'step') };
    }

    if (state.phase === 'error') return { word: state.failed ? 'Not sent' : 'Failed', color: 'red', meta };

    if (auth.blocker || auth.error) return { word: 'Setup needed', color: 'amber', meta };

    if (reply?.status === 'cancelled') return { word: 'Stopped', color: 'gray', meta };

    if (reply?.status === 'failed') return { word: 'Failed', color: 'red', meta };

    if (runs === 0) return { word: 'Ready', color: 'gray' };

    return { word: 'Done', color: 'green', meta };
}

// The status color's dot. While a run is live it breathes on the cadence of
// the thinking indicator's shimmer (1.5 s, the one ambient loop the chat
// already has); reduced motion keeps it still. It sits inline because the
// badge sets its label in a trimmed text run.
const breathe = { duration: 1.5, ease: 'easeInOut' as const, repeat: Infinity };

function StatusDot({ color, live }: { color: BadgeColor; live?: boolean }) {

    const reduced = useReducedMotion() ?? false;

    const pulsing = Boolean(live) && !reduced;

    return (
        <motion.span
            aria-hidden
            className="mr-1.5 inline-block size-1.5 rounded-full align-middle"
            style={{ backgroundColor: color === 'gray' ? 'var(--muted-foreground)' : badgeColors[color] }}
            initial={false}
            animate={{ opacity: pulsing ? [1, 0.35, 1] : 1 }}
            transition={pulsing ? breathe : spring.moderate}
        />
    );
}

// The word rolls through one grid cell when the status changes, the way the
// thinking indicator swaps its words: in from below on the moderate spring,
// out the top on its exit tween. popLayout lets both overlap while they pass.
function StatusWord({ word }: { word: string }) {

    return (
        <span className="inline-grid overflow-hidden">
            <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                    key={word}
                    className="col-start-1 row-start-1 truncate"
                    initial={{ y: '80%', opacity: 0 }}
                    animate={{ y: 0, opacity: 1, transition: spring.moderate }}
                    exit={{ y: '-80%', opacity: 0, transition: spring.moderate.exit }}
                >
                    {word}
                </motion.span>
            </AnimatePresence>
        </span>
    );
}

function RunStrip({ status, open, controls, onToggle, action }: { status: RunStatus; open: boolean; controls: string; onToggle: () => void; action?: ReactNode }) {

    return (
        <div className="flex h-9 items-center gap-1">
            <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? controls : undefined}
                onClick={onToggle}
                className="relative flex h-8 min-w-0 flex-1 items-center gap-2 rounded-xl pr-2 pl-1.5 text-left outline-none transition-colors duration-80 hover:bg-hover focus-visible:ring-1 focus-visible:ring-(--focus-ring) active:bg-active"
            >
                <span className="sr-only">{open ? 'Hide conversation. Agent: ' : 'Show conversation. Agent: '}</span>
                <motion.span
                    aria-hidden
                    initial={false}
                    animate={{ rotate: open ? 180 : 0 }}
                    transition={open ? spring.moderate : spring.moderate.exit}
                    className="grid size-5 shrink-0 place-items-center text-muted-foreground"
                >
                    <ChevronUp className="size-4" />
                </motion.span>
                <span className="flex min-w-0 items-center gap-2 truncate text-caption">
                    <StatusDot color={status.color} live={status.live} />
                    <StatusWord word={status.word} />
                </span>
                {status.meta && <span className={cn('ml-auto shrink-0 pl-2 font-mono text-muted-foreground tabular-nums', typeClass('caption'))}>{status.meta}</span>}
            </button>
            {action}
        </div>
    );
}

function ConversationLog({ auth, live }: { auth: Auth; live: boolean }) {

    const client = useQueryClient();

    const { designId, ready, loadError, turns, phase, notice, failed } = useConversation();

    const blocked = auth.blocked;

    const last = turns.at(-1);

    // The pending reply has no content or expandable steps yet.
    const pending = live && last?.role === 'assistant' && !last.text && !last.tools.length;

    const terminalNotice = (phase === 'error' && !!notice && last?.status === 'failed') || (notice === 'Stopped.' && last?.status === 'cancelled');

    const visibleTurns = pending || (terminalNotice && !last.text && !last.tools.length && !last.result) ? turns.slice(0, -1) : turns;

    const message = notice || (pending ? 'Reading request…' : '');

    const notices = message && (
        <>
            {phase === 'error' ? (
                <Banner status="error" size="compact" role="alert">
                    <BannerTitle>{failed ? 'Message not sent' : 'Run failed'}</BannerTitle>
                    <BannerDescription>{notice}</BannerDescription>
                    {failed && (
                        <BannerActions>
                            <BannerAction variant="secondary" leadingIcon={RotateCw} onClick={retryPrompt}>
                                Retry
                            </BannerAction>
                        </BannerActions>
                    )}
                </Banner>
            ) : (
                <p role="status" className={cn('flex items-center gap-1 text-muted-foreground', typeClass('subtitle'))}>
                    {live && <StatusDot color="accent" live />}
                    {message}
                </p>
            )}
        </>
    );

    // Before the first run the panel takes the height of what it shows, so an
    // empty conversation never covers more of the model than it needs.
    if (turns.length === 0)
        return (
            <div aria-busy={!ready} className="flex max-h-[min(24rem,calc(100dvh-16rem))] flex-col gap-5 overflow-auto px-4 py-4">
                {!ready && !loadError && <HistoryLoading />}
                {!ready && loadError && (
                    <Banner status="error" size="compact" role="alert">
                        <BannerTitle>Conversation unavailable</BannerTitle>
                        <BannerDescription>{loadError}</BannerDescription>
                        <BannerActions>
                            <BannerAction
                                variant="secondary"
                                leadingIcon={RotateCw}
                                onClick={() => {

                                    if (designId) void client.refetchQueries({ queryKey: historyKey(designId) });
                                }}
                            >
                                Try again
                            </BannerAction>
                        </BannerActions>
                    </Banner>
                )}
                {ready && (blocked ? <AgentSetup auth={auth} /> : <p className="text-caption text-muted-foreground">No messages yet</p>)}
                {notices}
            </div>
        );

    return (
        <MessageScroller className="max-h-[min(24rem,calc(100dvh-16rem))]" viewportClassName="flex-auto px-4" label="Agent runs">
            <MessageScrollerContent aria-busy={live} className="gap-4 py-4">
                {blocked && <AgentSetup auth={auth} />}
                <AnimatePresence initial={false}>
                    {visibleTurns.map((turn) => (
                        <MessageScrollerItem key={turn.id} anchor={turn.role === 'user'}>
                            {turn.role === 'user' ? (
                                <ChatMessage from="user" className="max-w-[92%] [&>div]:bg-hover">
                                    {turn.text}
                                </ChatMessage>
                            ) : (
                                <AssistantTurn turn={turn} live={live && turn === last} showEnding={!terminalNotice || turn !== last} />
                            )}
                        </MessageScrollerItem>
                    ))}
                </AnimatePresence>
                {notices}
            </MessageScrollerContent>
            <MessageScrollerButton />
        </MessageScroller>
    );
}

export interface AgentDockProps {
    /** Whether the conversation is open above the bar. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Narrow layout: icon-only strip actions. */
    compact?: boolean;
    className?: string;
}

/** The agent's floating bar: run strip, composer, and the conversation that opens above them. */
export function AgentDock({ open, onOpenChange, compact = false, className }: AgentDockProps) {

    const [value, setValue] = useState('');

    const [queue, setQueue] = useState<QueuedMessage[]>([]);

    const panel = useId();

    const sendPrompt = useSendPrompt();

    const auth = useAgentAuth();

    const conversation = useConversation();

    const { ready, turns, phase, designId, progress } = conversation;

    const composer = useRef<HTMLDivElement>(null);

    const revealPreview = useRef(false);

    useEffect(() => {

        if (ready && !compact && !turns.length && document.activeElement === document.body) composer.current?.querySelector('textarea')?.focus();
    }, [ready, compact, designId, turns.length]);

    useEffect(() => {

        if (revealPreview.current && progress.preview) {

            revealPreview.current = false;
            onOpenChange(false);
        }
    }, [progress.preview, onOpenChange]);

    const live = phase === 'submitted' || phase === 'streaming';

    const history = turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);

    const blocked = auth.blocked;

    const status = statusOf(conversation, auth);

    const placeholder = !ready
        ? 'Loading conversation…'
        : auth.blocker?.code === 'cli_missing'
          ? 'Install Grok CLI to start…'
          : auth.blocker?.code === 'provider_disabled'
            ? 'Enable the Grok provider to start…'
            : auth.needsLogin
              ? 'Authorize Grok CLI to start…'
              : turns.length
                ? 'Describe a design change…'
                : 'What would you like to design?';

    const action =
        phase === 'error' && conversation.failed ? (
            compact ? (
                <Tool label="Retry" size="icon-compact" onClick={retryPrompt}>
                    <RotateCw />
                </Tool>
            ) : (
                <Button variant="ghost" size="compact" leadingIcon={RotateCw} onClick={retryPrompt}>
                    Retry
                </Button>
            )
        ) : undefined;

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {

        if (event.key !== 'Escape' || event.defaultPrevented || !open) return;

        if ((event.target as Element).closest('[role="listbox"],[role="menu"],[role="dialog"]')) return;

        event.preventDefault();
        onOpenChange(false);
    };

    return (
        <div className={cn('pointer-events-auto relative', className)} onKeyDown={onKeyDown}>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.section
                        key="conversation"
                        id={panel}
                        aria-label="Conversation"
                        initial={{ opacity: 0, y: 12, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.98, transition: spring.slow.exit }}
                        transition={spring.slow}
                        style={{ transformOrigin: '50% 100%' }}
                        className="absolute inset-x-0 bottom-full mb-2"
                    >
                        <Elevated
                            offset={2}
                            shadowLevel={5}
                            className="glass glass-dense flex flex-col overflow-hidden rounded-2xl [--lh-body:22px] [--lh-caption:18px] [--lh-subtitle:22px]"
                        >
                            <ConversationLog auth={auth} live={live} />
                        </Elevated>
                    </motion.section>
                )}
            </AnimatePresence>
            <Elevated offset={2} shadowLevel={5} className="glass flex flex-col gap-0.5 rounded-2xl p-1">
                <RunStrip
                    status={status}
                    open={open}
                    controls={panel}
                    onToggle={() => {

                        revealPreview.current = false;
                        onOpenChange(!open);
                    }}
                    action={action}
                />
                <InputMessage
                    ref={composer}
                    value={value}
                    onValueChange={setValue}
                    history={history}
                    queue={queue}
                    onQueueChange={setQueue}
                    disabled={!ready}
                    status={live ? phase : phase === 'error' ? 'error' : 'idle'}
                    placeholder={placeholder}
                    sendLabel="Start run"
                    size="compact"
                    maxRows={5}
                    className="bg-surface-2/50"
                    onStop={() => void stopPrompt()}
                    onSend={(text) => {

                        if (auth.needsLogin) {

                            auth.connect();
                            onOpenChange(true);

                            return;
                        }

                        if (blocked || !ready) return;

                        setValue('');
                        revealPreview.current = true;
                        sendPrompt({ text });
                        onOpenChange(true);
                    }}
                />
            </Elevated>
        </div>
    );
}
