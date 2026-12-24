import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, type MotionStyle } from 'motion/react';
import { useQueryClient } from '@tanstack/react-query';
import {
    ArrowRight,
    AudioLines,
    Brain,
    ChevronDown,
    ChevronUp,
    Lightbulb,
    LoaderCircle,
    Mic,
    RotateCw,
    Sparkles,
    TriangleAlert,
    Users,
    WandSparkles,
    X,
    Zap,
    type LucideIcon,
} from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import {
    canTalk,
    causedRun,
    ConnectionNotice,
    ModelSearch,
    openProviderDialog,
    placeholderFor,
    ProviderTool,
    SEARCH_FROM,
    useConnection,
    wholeName,
} from '@/features/connect-provider';
import {
    addToRun,
    chooseModel,
    chooseTeam,
    draftWith,
    historyKey,
    openDesignResult,
    retryPrompt,
    showSuggestions,
    stopPrompt,
    summarizeActivity,
    useAgentModels,
    useAsked,
    useCompletion,
    useConversation,
    useEnhancePrompt,
    sendPrompt,
    useSuggestions,
    useTeamChoice,
    useTeamSetup,
    type ChatTurn,
    type ToolStep,
} from '@/features/send-prompt';
import { dismissVoiceProblem, endTalk, startTalk, useDictation, useTalk, voiceLevel } from '@/features/voice';
import { Tool } from '@/shared/components/tool';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { registerPrivateReset } from '@/shared/lib/private-state';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Badge, badgeColors, type BadgeColor } from '@/shared/ui/badge';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { ChatMessage } from '@/shared/ui/chat-message';
import { InputMessage, type QueuedMessage } from '@/shared/ui/input-message';
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem } from '@/shared/ui/message-scroller';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '@/shared/ui/select';
import { Tooltip } from '@/shared/ui/tooltip';

import { starters } from '../lib/next-prompt';

import { StarBorder } from './StarBorder';
import { TeamSetupButton, TeamSetupDialog } from './TeamSetup';
import { LanguagePicker, useSpokenColor, VoiceBars, VoiceStage } from './VoiceStage';
import { WhereNext } from './WhereNext';
import { AssistantTurn, EmptyState, HistoryLoading } from './turns';

import type { Activity } from './ActivityLog';

// What each model is for, at a glance: a broad new design, the hardest
// problems, a quick edit. Unknown models (a configured default) get the first.
const modelIcons: [prefix: string, icon: LucideIcon][] = [
    ['claude-fable-', Brain],
    ['claude-sonnet-', Zap],
    // Claude Code knows them by their short names.
    ['fable', Brain],
    ['sonnet', Zap],
    ['haiku', Zap],
];

const modelIcon = (id: string) => modelIcons.find(([prefix]) => id.startsWith(prefix))?.[1] ?? Sparkles;

/** Picks the design agent's model for the next run; hidden when the provider offers no choice. */
function ModelPicker({ disabled }: { disabled: boolean }) {

    const { models, selected } = useAgentModels();

    if (models.length < 2 || !selected) return null;

    const choose = (id: string) => chooseModel(id === models[0]?.id ? undefined : id);

    // Both controls bring a box of their own, which has to shrink too, or a long name covers the buttons next to it.
    if (models.length > SEARCH_FROM * 2)
        return (
            <div className="min-w-0">
                <ModelSearch compact models={models} value={selected.id} disabled={disabled} onChange={choose} />
            </div>
        );

    return (
        <div className="flex min-w-0 items-center gap-1 [&>div]:min-w-0">
            <Select size="compact" value={selected.id} disabled={disabled} onValueChange={choose}>
                <SelectTrigger
                    variant="borderless"
                    icon={modelIcon(selected.id)}
                    aria-label="AI model"
                    title={[selected.label, selected.detail].filter(Boolean).join(': ')}
                    className="w-fit max-w-full min-w-0"
                />
                <SelectContent className="w-80">
                    {models.map((model, index) => (
                        <SelectGroup key={model.id} aria-label={model.label + ': ' + model.detail}>
                            <SelectLabel className="flex items-center justify-between gap-2 pt-2 pb-1">
                                <span className="truncate">{model.detail}</span>
                                {model.recommended ? (
                                    <Badge size="compact" color="green" className="shrink-0">
                                        Recommended
                                    </Badge>
                                ) : model.highUsage ? (
                                    <Badge size="compact" color="amber" className="shrink-0">
                                        High usage
                                    </Badge>
                                ) : null}
                            </SelectLabel>
                            <SelectItem index={index} value={model.id} icon={modelIcon(model.id)} className={wholeName}>
                                {model.label}
                            </SelectItem>
                        </SelectGroup>
                    ))}
                </SelectContent>
            </Select>
            {selected.highUsage && (
                <span
                    role="note"
                    title={selected.label + ' costs more per token and thinks longer, so each run uses a lot more of your usage.'}
                    className={cn('flex min-w-0 items-center gap-1 text-amber-600 dark:text-amber-400', typeClass('caption', 'compact'))}
                >
                    <TriangleAlert size={14} strokeWidth={1.75} aria-hidden className="shrink-0" />
                    <span className="truncate">Uses a lot of usage</span>
                </span>
            )}
        </div>
    );
}

const names = new Intl.ListFormat('en');

/** Asks for specialists in every run; hidden when the provider cannot lead a team. */
function TeamSwitch({ disabled }: { disabled: boolean }) {

    const { teams } = useAgentModels();

    const team = useTeamChoice((state) => state.team);

    const agents = useTeamSetup((state) => state.agents);

    if (!teams) return null;

    const who = agents.length
        ? names.format(agents.map((agent) => agent.name)) + (agents.length === 1 ? ' builds' : ' build') + ' with the lead.'
        : 'Several agents build together.';

    return (
        <Tooltip content={team ? who + ' Takes longer and uses more.' : 'Let several agents build together'}>
            <Button
                variant="ghost"
                size="compact"
                leadingIcon={Users}
                active={team}
                aria-pressed={team}
                disabled={disabled}
                onClick={() => chooseTeam(!team)}
                className={cn('shrink-0', team && 'text-foreground')}
            >
                Team
            </Button>
        </Tooltip>
    );
}

// The agent lives in one bar at the bottom of the canvas. Its top row, the run
// strip, names what the agent is doing in a word or two, marked by color, and
// is the control that opens the conversation upward over the canvas. Sending
// a prompt opens it too.

type Connection = ReturnType<typeof useConnection>;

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

    if (!step) return 'Working';

    const command = step.command ?? '';

    if (/simulat/i.test(command)) return 'Simulating';

    if (/evaluat|metric|compare/i.test(command)) return 'Evaluating';

    if (/build|compile|mesh|export/i.test(command)) return 'Building';

    const words: Record<string, string> = {
        Read: 'Reading',
        read_file: 'Reading',
        write: 'Writing',
        Write: 'Writing',
        search_replace: 'Editing',
        Edit: 'Editing',
        edit_file: 'Editing',
        write_file: 'Writing',
        apply_patch: 'Writing',
        Glob: 'Searching',
        Grep: 'Searching',
        Search: 'Searching',
        Bash: 'Running',
        shell: 'Running',
        view_image: 'Looking',
        check_design: 'Checking',
        run_simulation: 'Simulating',
        set_environment: 'Building',
        view_design: 'Looking',
        show_parts: 'Showing',
        apply_edits: 'Building',
        measure_design: 'Measuring',
        stress_test: 'Testing',
        cad_reference: 'Reading',
        delegate: 'Teamwork',
        wait_for_team: 'Teamwork',
    };

    return words[step.tool] ?? 'Working';
}

// Blue while working, green when done, amber when it needs you, red when it
// failed, gray while idle or stopped.
function statusOf(state: ConversationState, { offline, blocked }: Connection): RunStatus {

    const runs = state.turns.filter((turn) => turn.role === 'user').length;

    const meta = runs === 0 ? undefined : plural(runs, 'run');

    const reply = latest(state.turns, 'assistant');

    if (!state.ready) return state.loadError ? { word: 'Unavailable', color: 'red' } : { word: 'Loading', color: 'gray' };

    if (state.phase === 'submitted') return { word: 'Starting', color: 'accent', live: true };

    if (state.phase === 'streaming') {

        const tools = reply?.tools ?? [];

        const active = [...tools].reverse().find((step) => step.status === 'active');

        const { steps } = summarizeActivity(reply?.activity ?? []);

        const { stage, attempt } = state.progress;

        return {
            word: active ? stepWord(active) : (stage ?? 'Working'),
            color: 'accent',
            live: true,
            meta: attempt ? 'Attempt ' + attempt : steps === 0 ? undefined : plural(steps, 'step'),
        };
    }

    if (state.phase === 'error') return { word: state.failed ? 'Not sent' : 'Failed', color: 'red', meta };

    // Not the provider's fault, so it is not called a setup.
    if (offline) return { word: 'Offline', color: 'red', meta };

    if (blocked) return { word: 'Setup needed', color: 'amber', meta };

    if (reply?.status === 'cancelled') return { word: 'Stopped', color: 'gray', meta };

    if (reply?.status === 'failed') return { word: 'Failed', color: 'red', meta };

    if (runs === 0) return { word: 'Ready', color: 'gray' };

    return { word: 'Done', color: 'green', meta };
}

/** What a live run is doing, in the agent's own words when it has said; undefined while idle. */
function activityOf({ phase, notice, noticeAt, startedAt }: ConversationState): Activity | undefined {

    if (phase !== 'submitted' && phase !== 'streaming') return undefined;

    return { text: notice || (phase === 'submitted' ? 'Starting the run…' : 'Working on the design…'), since: noticeAt, startedAt };
}

/**
 * Says the current step to screen readers, once for the whole panel and open or closed. A
 * step that passes within a moment is left out, so a busy run does not talk without pause.
 */
function Announcer({ text }: { text: string }) {

    const [said, setSaid] = useState('');

    useEffect(() => {

        const timer = setTimeout(() => setSaid(text), 1200);

        return () => clearTimeout(timer);
    }, [text]);

    return (
        <span role="status" aria-live="polite" className="sr-only">
            {said}
        </span>
    );
}

const continueText = 'Continue where you stopped.';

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

interface RunStripProps {
    status: RunStatus;
    /** The live run's current step, shown while the conversation is closed. */
    activity?: Activity;
    open: boolean;
    controls: string;
    toggle: Ref<HTMLButtonElement>;
    onToggle: () => void;
    action?: ReactNode;
}

function RunStrip({ status, activity, open, controls, toggle, onToggle, action }: RunStripProps) {

    return (
        <div className="flex h-9 items-center gap-1">
            <button
                ref={toggle}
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
                <Badge color={status.color} size="compact" className="shrink-0" style={{ fontVariationSettings: fontWeights.semibold }}>
                    <StatusDot color={status.color} live={status.live} />
                    <StatusWord word={status.word} />
                </Badge>
                {activity && !open && <span className={cn('min-w-0 truncate text-muted-foreground', typeClass('caption'))}>{activity.text}</span>}
                {status.meta && <span className={cn('ml-auto shrink-0 pl-2 font-mono text-muted-foreground tabular-nums', typeClass('caption'))}>{status.meta}</span>}
            </button>
            {action}
        </div>
    );
}

function ConversationLog({ connection: { blocked, offline, problem } }: { connection: Connection }) {

    const client = useQueryClient();

    const conversation = useConversation();

    const { designId, ready, loadError, turns, phase, notice, failed } = conversation;

    const activity = activityOf(conversation);

    const reply = latest(turns, 'assistant');

    const last = turns.at(-1);

    const onContinue = !activity && !blocked ? () => void sendPrompt(continueText) : undefined;

    // What the provider refused is told once, by the notice at the end, which also has the way out.
    const failedRun = !activity && last?.status === 'failed' && last.reason && problem && causedRun(problem, last.reason) ? { reason: last.reason, onContinue } : undefined;

    // A live run shows its notice as the reply's current step, and a run that failed says why itself.
    const notices = notice && !activity && notice !== reply?.reason && (
        <>
            {phase === 'error' ? (
                <Banner status="error" size="compact" role="alert">
                    <BannerTitle>{failed ? 'Message not sent' : 'Live updates stopped'}</BannerTitle>
                    <BannerDescription>{notice}</BannerDescription>
                    {failed && (
                        <BannerActions>
                            <BannerAction variant="secondary" leadingIcon={RotateCw} onClick={retryPrompt}>
                                Retry
                            </BannerAction>
                            {/* A server that is away is no matter of the provider. */}
                            {!offline && (
                                <BannerAction variant="ghost" onClick={() => openProviderDialog()}>
                                    AI provider
                                </BannerAction>
                            )}
                        </BannerActions>
                    )}
                </Banner>
            ) : (
                <p className={cn('text-muted-foreground', typeClass('caption'))}>{notice}</p>
            )}
        </>
    );

    // Before the first run the panel takes the height of what it shows, so an
    // empty conversation never covers more of the model than it needs.
    if (turns.length === 0)
        return (
            <div aria-busy={!ready} className="flex max-h-(--log) flex-col gap-5 overflow-auto px-4 pt-2 pb-4">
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
                {ready && <EmptyState blocked={blocked} />}
                {notices}
            </div>
        );

    return (
        <MessageScroller className="h-(--log)" viewportClassName="px-4 pb-4" label="Agent runs">
            <MessageScrollerContent aria-busy={activity !== undefined} className="gap-8 pt-3 pb-5">
                <AnimatePresence initial={false}>
                    {turns.map((turn) => (
                        <MessageScrollerItem key={turn.id} anchor={turn.role === 'user'}>
                            {turn.role === 'user' ? (
                                // The stock bubble has the panel's own gray in dark.
                                <ChatMessage from="user" className="[&>div]:bg-active">
                                    {turn.text}
                                </ChatMessage>
                            ) : (
                                <AssistantTurn
                                    turn={turn}
                                    activity={turn.id === last?.id ? activity : undefined}
                                    onContinue={turn.id === last?.id ? onContinue : undefined}
                                    latest={turn.id === last?.id}
                                    explained={turn.id === last?.id && failedRun !== undefined}
                                />
                            )}
                        </MessageScrollerItem>
                    ))}
                </AnimatePresence>
                {notices}
                {/* At the end, next to the composer it holds back. A live run has its provider already. */}
                {!activity && <ConnectionNotice run={failedRun} />}
            </MessageScrollerContent>
            <MessageScrollerButton />
        </MessageScroller>
    );
}

// Where the conversation stands and how tall its messages are. At the side they reach up to
// the project pill: 64px above, 12px below, the 8px gap and the 40px header, less the bar.
// In the middle they leave the model a strip of the screen above them.
const sidePlace = 'left-0 w-(--side) [--log:calc(100dvh-7.75rem-var(--bar,8rem))]';

const centerPlace = 'inset-x-0 mx-auto w-(--center) [--log:clamp(12rem,calc(100dvh-30rem),24rem)]';

/** 0 while the bar stands in the middle, 1 at the side, and the way between them on one spring. */
function useSideways(side: boolean) {

    const reduced = useReducedMotion() ?? false;

    const at = useMotionValue(side ? 1 : 0);

    useLayoutEffect(() => {

        const glide = animate(at, side ? 1 : 0, reduced ? { duration: 0 } : spring.slow);

        return () => glide.stop();
    }, [at, reduced, side]);

    return at;
}

export interface AgentDockProps {
    /** Whether the conversation is open above the bar. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Narrow layout: icon-only strip actions. */
    compact?: boolean;
    /** The project it writes to. Mount it anew for another one. */
    designId: string | undefined;
    /** Something else needs the height, so the bar keeps its suggestions to itself. */
    brief?: boolean;
    /** The dock stands at the left, so the conversation takes the height of the window. */
    side?: boolean;
    /** The bar's CSS width in the middle and at the side. */
    widths: { center: string; side: string };
    /** Told how many pixels the dock takes from its lower edge up. Not while someone writes: the model stays still. */
    onHeight?: (height: number) => void;
}

/** What was written or waits in each project, kept until the page is left. */
const drafts = new Map<string, { value: string; queue: QueuedMessage[] }>();

registerPrivateReset(() => drafts.clear());

/** The agent's floating bar: run strip, composer, and the conversation that opens above them. It places itself across the width of its parent. */
export function AgentDock({ designId, open, onOpenChange, compact = false, brief = false, side = false, widths, onHeight }: AgentDockProps) {

    const [value, setValue] = useState(() => drafts.get(designId ?? '')?.value ?? '');

    const [settingUp, setSettingUp] = useState(false);

    const [queue, setQueue] = useState<QueuedMessage[]>(() => drafts.get(designId ?? '')?.queue ?? []);

    useEffect(() => {

        if (designId) drafts.set(designId, { value, queue });
    }, [designId, value, queue]);

    const panel = useId();

    const toggle = useRef<HTMLButtonElement>(null);

    const composer = useRef<HTMLDivElement>(null);

    const dock = useRef<HTMLDivElement>(null);

    const log = useRef<HTMLElement>(null);

    const writing = useRef(false);

    writing.current = value !== '';

    const at = useSideways(side);

    // The bar grows with the draft and the suggestions; at the side, the conversation gives way to it.
    useLayoutEffect(() => {

        const element = dock.current;

        if (!element) return;

        const panelHeight = () => (open && log.current ? log.current.offsetHeight + 8 : 0);

        const measure = () => element.style.setProperty('--bar', element.offsetHeight + 'px');

        measure();
        onHeight?.(element.offsetHeight + panelHeight());

        const observer = new ResizeObserver(() => {

            measure();

            if (!writing.current) onHeight?.(element.offsetHeight + panelHeight());
        });

        observer.observe(element);

        if (open && log.current) observer.observe(log.current);

        return () => observer.disconnect();
    }, [onHeight, open]);

    const connection = useConnection();

    const conversation = useConversation();

    const { turns, phase } = conversation;

    // Right after a switch the store still holds the previous project.
    const ready = conversation.ready && conversation.designId === designId;

    const enhance = useEnhancePrompt(designId);

    const live = phase === 'submitted' || phase === 'streaming';

    const { additions, models } = useAgentModels();

    // Why a message that should have gone out at once still waits.
    const [held, setHeld] = useState('');

    const mounted = useRef(true);

    useEffect(() => {

        mounted.current = true;

        return () => {

            mounted.current = false;
        };
    }, []);

    useEffect(() => {

        if (!live) setHeld('');
    }, [live]);

    const history = turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);

    const { blocked, problem, refresh: checkConnection } = connection;

    const status = statusOf(conversation, connection);

    // A run that failed may have hit a limit or a key that no longer works; the server knows by now.
    const failing = phase === 'error' || latest(turns, 'assistant')?.status === 'failed';

    const ran = useRef(false);

    useEffect(() => {

        if (live) ran.current = true;
        else if (ran.current) {

            ran.current = false;

            if (failing) void checkConnection();
        }
    }, [checkConnection, failing, live]);

    const activity = activityOf(conversation);

    const next = useSuggestions({ enabled: ready && !blocked });

    // A model can be there before any conversation; ideas for a new one would make no sense then.
    const blank = useAssembly((state) => !state.model?.parts.length) && turns.length === 0;

    const directions = blank && ready && !blocked ? starters : next.items;

    // Asked for only where its answer could show: the caret at the end of the draft.
    const canAsk = useCallback(() => {

        const field = composer.current?.querySelector('textarea');

        return field === document.activeElement && field?.selectionStart === field?.value.length;
    }, []);

    const { completion, dismiss } = useCompletion({ designId, value, enabled: ready && !blocked, canAsk });

    const dictation = useDictation({ value, onChange: setValue });

    const talking = useTalk((state) => state.phase !== 'off');

    const talkProblem = useTalk((state) => state.problem);

    const spokenColor = useSpokenColor();

    // While voice is on its own stage says what is wrong.
    const voiceProblem = dictation.problem || (talking ? '' : talkProblem);

    // Requests are spoken long after the click that started the talk, so they need today's state.
    const liveNow = useRef(live);

    liveNow.current = live;

    const talk = () => {

        if (!designId) return;
        dictation.stop();
        dictation.dismiss();
        void startTalk({
            designId,
            handlers: {
                onRequest: (text) => {

                    if (liveNow.current) setQueue((waiting) => [...waiting, { id: 'voice-' + crypto.randomUUID(), text, files: [] }]);
                    else sendPrompt(text);
                },
                onStop: () => void stopPrompt(),
            },
        });
    };

    // Another project is another conversation.
    useEffect(() => endTalk, []);

    // A project without a conversation starts with the first request, so the keyboard is there already.
    useEffect(() => {

        if (ready && !compact && !turns.length && document.activeElement === document.body) composer.current?.querySelector('textarea')?.focus({ preventScroll: true });
    }, [compact, designId, ready, turns.length]);

    // The keyboard goes on where the voice ended.
    const talked = useRef(false);

    useEffect(() => {

        if (talked.current && !talking) composer.current?.querySelector('textarea')?.focus({ preventScroll: true });
        talked.current = talking;
    }, [talking]);

    /** Hands a message to the live run instead of waiting for its end; a run that takes none leaves it first in the queue. */
    const sendNow = async (item: QueuedMessage) => {

        setHeld('');
        setQueue((waiting) => waiting.filter(({ id }) => id !== item.id));

        if (!talking) onOpenChange(true);

        if (await addToRun(item.text)) return;

        // Another project is open by now: the message waits in its own.
        if (!mounted.current) {

            const kept = designId ? drafts.get(designId) : undefined;

            if (designId && kept) drafts.set(designId, { ...kept, queue: [item, ...kept.queue] });

            return;
        }

        // The queue only sends when a run ends, so after that the message goes out here.
        if (!liveNow.current && sendPrompt(item.text)) return;

        setQueue((waiting) => [item, ...waiting]);
        setHeld('This run is about to end, so your message goes out right after it.');
    };

    /** The last message that came from elsewhere on the page; the next one replaces it. */
    const asked = useRef('');

    const pick = (prompt: string) => {

        setValue((draft) => draftWith(draft, prompt, asked.current ? [...directions, { kind: 'improve', title: '', prompt: asked.current }] : directions));

        // After the new text is in the field, with the caret behind it.
        requestAnimationFrame(() => {

            const field = composer.current?.querySelector('textarea');

            field?.focus();
            field?.setSelectionRange(field.value.length, field.value.length);
        });
    };

    useEffect(() =>
        useAsked.subscribe(({ prompt }) => {

            if (!prompt) return;
            pick(prompt);
            asked.current = prompt;
            useAsked.setState({ prompt: null });
        }),
    );

    // Each of the two buttons goes away when it is used, so the keyboard moves on to the other.
    const toggleDirections = (shown: boolean) => {

        showSuggestions(shown);
        requestAnimationFrame(() =>
            composer.current?.parentElement
                ?.querySelector<HTMLElement>(shown ? '[aria-label="Hide suggestions"]' : '[aria-label="Show suggestions"]')
                ?.focus({ preventScroll: true }),
        );
    };

    const result = latest(turns, 'assistant')?.result;

    const { status: outcome } = latest(turns, 'assistant') ?? {};

    // What Tab writes into an empty composer: a run that broke off goes on before anything new.
    const nextPrompt = outcome === 'failed' || outcome === 'cancelled' ? continueText : directions[0]?.prompt;

    const placeholder = !ready
        ? 'Loading conversation…'
        : connection.offline
          ? 'Waiting for the server…'
          : blocked && problem && connection.status
            ? placeholderFor(problem, connection.status)
            : 'Describe a design change…';

    // The latest iteration stays one click away while the conversation is closed.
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
        ) : result && !open && !live ? (
            compact ? (
                <Tool label="Open in viewport" size="icon-compact" onClick={() => openDesignResult(result)}>
                    <ArrowRight />
                </Tool>
            ) : (
                <Button variant="ghost" size="compact" trailingIcon={ArrowRight} onClick={() => openDesignResult(result)}>
                    Open in viewport
                </Button>
            )
        ) : undefined;

    // Focus inside the closing conversation moves to the control that reopens it.
    const close = () => {

        if (document.getElementById(panel)?.contains(document.activeElement)) toggle.current?.focus();
        onOpenChange(false);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {

        if (event.key !== 'Escape' || event.defaultPrevented || !(open || talking || dictation.on)) return;

        if ((event.target as Element).closest('[role="listbox"],[role="menu"],[role="dialog"]')) return;

        event.preventDefault();

        // Voice goes first; the conversation stays for a second press.
        if (talking) return endTalk();

        if (dictation.on) return dictation.stop();
        close();
    };

    return (
        <div ref={dock} className="relative w-full" style={{ '--center': widths.center, '--side': widths.side } as CSSProperties} onKeyDown={onKeyDown}>
            <AnimatePresence initial={false}>
                {open && (
                    // It opens and closes in its place at the side; only the bar travels.
                    <motion.section
                        ref={log}
                        key="conversation"
                        id={panel}
                        aria-label="Conversation"
                        initial={{ opacity: 0, y: 12, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.98, transition: spring.slow.exit }}
                        transition={spring.slow}
                        style={{ transformOrigin: '50% 100%' }}
                        className={cn('pointer-events-auto absolute bottom-full mb-2', side ? sidePlace : centerPlace)}
                    >
                        <Elevated
                            offset={2}
                            shadowLevel={5}
                            className="glass glass-dense flex flex-col overflow-hidden rounded-2xl [--lh-body:22px] [--lh-caption:18px] [--lh-subtitle:22px]"
                        >
                            <header className="flex h-10 shrink-0 items-center justify-between border-b border-border pr-1 pl-4">
                                <h2 className={cn('truncate text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                                    Conversation
                                </h2>
                                <Tool label="Hide conversation" size="icon-compact" className="text-muted-foreground" onClick={close}>
                                    <ChevronDown />
                                </Tool>
                            </header>
                            <ConversationLog connection={connection} />
                        </Elevated>
                    </motion.section>
                )}
            </AnimatePresence>
            <motion.div
                className="pointer-events-auto ml-[calc((100%-var(--center))/2*(1-var(--at)))] w-[calc(var(--center)+(var(--side)-var(--center))*var(--at))]"
                style={{ '--at': at } as MotionStyle}
            >
                <StarBorder voice={talking || dictation.on ? voiceLevel : undefined} color={talking ? spokenColor : undefined}>
                    <Elevated offset={2} shadowLevel={5} className="glass flex flex-col gap-0.5 rounded-2xl p-1">
                        <RunStrip status={status} activity={activity} open={open} controls={panel} toggle={toggle} onToggle={() => onOpenChange(!open)} action={action} />
                        <AnimatePresence initial={false}>
                            {next.shown && !talking && !brief && (next.loading || directions.length > 0) && (
                                <motion.div
                                    key="next"
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: 'auto', opacity: 1 }}
                                    exit={{ height: 0, opacity: 0, transition: { duration: spring.moderate.exit.duration } }}
                                    transition={{ ...spring.moderate, bounce: 0 }}
                                    className="shrink-0 overflow-hidden"
                                >
                                    <WhereNext
                                        title={blank ? 'Start with' : 'Where next'}
                                        items={directions}
                                        loading={next.loading}
                                        onPick={(item) => pick(item.prompt)}
                                        onHide={() => toggleDirections(false)}
                                    />
                                </motion.div>
                            )}
                        </AnimatePresence>
                        {voiceProblem && (
                            <div role="alert" className={cn('flex items-center gap-2 py-1 pr-1 pl-2 text-foreground', typeClass('caption'))}>
                                <TriangleAlert size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1">{voiceProblem}</span>
                                <Tool
                                    label="Dismiss"
                                    size="icon-compact"
                                    onClick={() => {

                                        dictation.dismiss();
                                        dismissVoiceProblem();
                                    }}
                                >
                                    <X />
                                </Tool>
                            </div>
                        )}
                        {held && queue.length > 0 && (
                            <p role="status" className={cn('px-2 py-1 text-muted-foreground', typeClass('caption'))}>
                                {held}
                            </p>
                        )}
                        {talking && <VoiceStage waiting={queue.length} />}
                        {/* Stays in place while talking: it holds the draft and sends what waits in the queue. */}
                        <div hidden={talking}>
                            <InputMessage
                                ref={composer}
                                value={value}
                                onValueChange={setValue}
                                history={history}
                                queue={queue}
                                onQueueChange={setQueue}
                                onSendNow={additions && conversation.session ? (item) => void sendNow(item) : undefined}
                                sendNowHint="The agent reads it after its current step, then finishes what it started"
                                disabled={!ready}
                                // None while the project loads, so nothing that waits is sent too early.
                                // `error` holds what waits until runs are possible again.
                                status={!ready ? undefined : live ? phase : phase === 'error' || blocked ? 'error' : 'idle'}
                                placeholder={placeholder}
                                placeholderSuggestion={ready && !live && !blocked ? nextPrompt : undefined}
                                completion={completion}
                                onCompletionDismiss={dismiss}
                                sendLabel="Start run"
                                size="compact"
                                // Grows with a long prompt; less while the conversation shares the height.
                                maxRows={open ? 8 : 14}
                                // 12px: the dock's 16px corner less its 4px inset.
                                className="rounded-xl bg-surface-2/50"
                                leftSlot={
                                    dictation.on ? (
                                        <LanguagePicker />
                                    ) : (
                                        <div className="flex min-w-0 items-center gap-1">
                                            <ModelPicker disabled={!ready || blocked || live} />
                                            <ProviderTool named={models.length < 2} size="icon-compact" className="shrink-0" />
                                            <TeamSwitch disabled={!ready || blocked || live} />
                                            <TeamSetupButton disabled={!ready || blocked || live} onOpen={() => setSettingUp(true)} />
                                        </div>
                                    )
                                }
                                rightSlot={
                                    <>
                                        {!next.shown && ready && !live && (blank || turns.length > 0) && (
                                            <Tool label="Show suggestions" size="icon-compact" onClick={() => toggleDirections(true)}>
                                                <Lightbulb />
                                            </Tool>
                                        )}
                                        <Tool
                                            label={enhance.isPending ? 'Enhancing…' : enhance.isError ? 'Could not enhance. Try again' : 'Enhance prompt'}
                                            size="icon-compact"
                                            disabled={!ready || blocked || live || !value.trim() || enhance.isPending}
                                            onClick={() => {

                                                const draft = value.trim();

                                                // What was typed or sent meanwhile stays as it is.
                                                enhance.mutate(draft, { onSuccess: (text) => setValue((now) => (now.trim() === draft ? text : now)) });
                                            }}
                                        >
                                            {enhance.isPending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <WandSparkles />}
                                        </Tool>
                                        <Tool
                                            label={dictation.on ? 'Stop dictating' : 'Dictate'}
                                            size="icon-compact"
                                            aria-pressed={dictation.on}
                                            disabled={!ready || blocked}
                                            onClick={dictation.toggle}
                                        >
                                            {dictation.on ? <VoiceBars /> : <Mic />}
                                        </Tool>
                                        {canTalk(connection.status?.provider) && (
                                            <Tool label="Talk to the team" size="icon-compact" disabled={!ready || blocked} onClick={talk}>
                                                <AudioLines />
                                            </Tool>
                                        )}
                                    </>
                                }
                                onStop={() => void stopPrompt()}
                                onSend={(text, files, queued) => {

                                    if (!ready) return;

                                    // The conversation says what is missing and offers the way there.
                                    if (blocked) {

                                        if (queued?.queuedId) setQueue((waiting) => [{ id: queued.queuedId ?? '', text, files }, ...waiting]);

                                        return onOpenChange(true);
                                    }

                                    // A message from the queue leaves the draft alone.
                                    if (queued?.queuedId) {

                                        const { queuedId } = queued;

                                        if (!sendPrompt(text)) setQueue((waiting) => [{ id: queuedId, text, files }, ...waiting]);

                                        return;
                                    }

                                    dictation.stop();

                                    if (!sendPrompt(text)) return;
                                    setValue('');

                                    // Someone who talks watches the model, not the text.
                                    if (!talking) onOpenChange(true);
                                }}
                            />
                        </div>
                    </Elevated>
                </StarBorder>
            </motion.div>
            <Announcer text={activity?.text ?? (phase === 'error' ? conversation.notice : '')} />
            <TeamSetupDialog open={settingUp} onOpenChange={setSettingUp} />
        </div>
    );
}
