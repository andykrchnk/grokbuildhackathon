import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Box, MessageSquareText, Plus, X } from 'lucide-react';

import type { StressReport } from '@repo/types';
import { askAbout, hoverMark, readStress, useStress } from '@/entities/stress';
import { focusCamera } from '@/features/control-camera';
import { useStressTest, type StressBlock, type StressSession } from '@/features/run-stress-test';
import { useConversation } from '@/features/send-prompt';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { Tool } from '@/shared/components/tool';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import type { IconComponent } from '@/shared/lib/icon-context';
import { SizeProvider, typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion';
import { Button } from '@/shared/ui/button';
import { ScrollArea } from '@/shared/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';
import { Skeleton } from '@/shared/ui/skeleton';
import { TooltipGroup } from '@/shared/ui/tooltip';

import { Dot, Note, when } from './bits';
import { Details } from './Details';
import { Setup } from './Setup';
import { LiveVerdict, VerdictSkeleton } from './Verdict';
import { View } from './View';

interface StressPanelProps {
    open: boolean;
    /** Under 960px the panel is a sheet at the lower edge. */
    compact: boolean;
    experimentId: string | undefined;
    /** Pixels from the top of the screen to a panel at the side, and from the bottom to a sheet. */
    top: number;
    bottom: number;
    onClose: () => void;
    /** Writes a message to the agent for the person to send. Without a conversation there is nobody to ask. */
    onAsk?: (prompt: string) => void;
    onHeight: (height: number) => void;
}

export function StressPanel({ open, ...props }: StressPanelProps) {

    return <AnimatePresence>{open && <Session {...props} />}</AnimatePresence>;
}

type OpenPanelProps = Omit<StressPanelProps, 'open'>;

/** A calculation goes on when the window gets narrow and the panel turns into a sheet. */
function Session(props: OpenPanelProps) {

    const session = useStressTest({ experimentId: props.experimentId, finished: useFinishedTests() });

    return <Surface key={props.compact ? 'sheet' : 'panel'} session={session} {...props} />;
}

/** How many stress tests the agent has finished in this conversation. */
function useFinishedTests() {

    return useConversation(({ turns }) =>
        turns.reduce((total, { tools }) => total + (tools?.filter(({ tool, status }) => tool.endsWith('stress_test') && status === 'complete').length ?? 0), 0),
    );
}

function Surface({ session, compact, top, bottom, onClose, onAsk, onHeight }: OpenPanelProps & { session: StressSession }) {

    const ref = useRef<HTMLElement>(null);

    // The part on screen is what this is about, and the camera may still be close to a weak point of the last one.
    const partId = session.part?.id;

    useEffect(() => {

        if (partId) focusCamera(partId);
    }, [partId]);

    // Focus goes back to the button that opened the panel, but only if it is still in here.
    useLayoutEffect(() => {

        const node = ref.current;

        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        return () => {

            hoverMark(null);

            if (node?.contains(document.activeElement) && previous?.isConnected && !node.contains(previous)) previous.focus({ preventScroll: true });
        };
    }, []);

    useEffect(() => {

        const node = ref.current;

        if (!node) return;

        const observer = new ResizeObserver(() => onHeight(node.offsetHeight));

        observer.observe(node);

        return () => observer.disconnect();
    }, [onHeight]);

    // Escape takes back the last thing first: a mark that waits for its place, then the panel.
    useEffect(() => {

        const onKeyDown = (event: KeyboardEvent) => {

            if (event.key !== 'Escape' || event.defaultPrevented) return;

            const { placing, set } = useStress.getState();

            const target = event.target instanceof HTMLElement ? event.target : null;

            if (placing) set({ placing: null });
            else {

                // Fields, menus and the conversation have their own use for the key.
                const isElsewhere = target !== document.body && !target?.closest('canvas') && !ref.current?.contains(target);

                if (isElsewhere || target?.closest('input,textarea') || document.querySelector('[data-popup-open]')) return;
                onClose();
            }

            event.preventDefault();
            event.stopImmediatePropagation();
        };

        window.addEventListener('keydown', onKeyDown, { capture: true });

        return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
    }, [onClose]);

    return (
        <SizeProvider size="compact">
            <motion.section
                ref={ref}
                aria-label="Stress test"
                initial={{ opacity: 0, ...(compact ? { y: 12 } : { x: 12 }) }}
                animate={{ opacity: 1, x: 0, y: 0 }}
                exit={{ opacity: 0, ...(compact ? { y: 12 } : { x: 12 }), transition: spring.moderate.exit }}
                transition={spring.moderate}
                className={cn('fixed z-30 flex flex-col', compact ? 'inset-x-3' : 'right-3 w-[340px]')}
                // Beside the model it ends above the view cube. As a sheet it leaves the upper half to the model.
                style={compact ? { bottom, maxHeight: 'calc(50dvh - ' + bottom + 'px)', minHeight: 208 } : { top, maxHeight: 'calc(100dvh - ' + (top + 120) + 'px)' }}
            >
                <Elevated offset={2} shadowLevel={4} className="glass glass-dense flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl">
                    <Header session={session} compact={compact} onClose={onClose} />
                    <Body session={session} compact={compact} />
                    <Footer session={session} onAsk={onAsk} />
                </Elevated>
            </motion.section>
        </SizeProvider>
    );
}

// Icons of the menus, kept outside so that a menu does not build them again on every render.
const dots: Record<'pass' | 'fail' | 'rough' | 'none', IconComponent> = {
    pass: () => <Dot outcome="pass" className="mx-1" />,
    fail: () => <Dot outcome="fail" className="mx-1" />,
    rough: () => <Dot outcome="rough" className="mx-1" />,
    none: () => <Dot className="mx-1" />,
};

/** A test that no longer fits its part has no outcome to show. */
const dotOf = (report: StressReport | undefined) => dots[report && !report.stale ? readStress(report).outcome : 'none'];

function PartSelect({ session, className }: { session: StressSession; className?: string }) {

    const { part, parts, tellingOf } = session;

    const isTested = parts.some(({ id }) => tellingOf(id));

    return (
        <Select value={part?.id} onValueChange={session.pickPart}>
            <SelectTrigger aria-label="Part" placeholder="Pick a part" title={part?.name} className={className} />
            <SelectContent>
                {parts.map(({ id, name }, index) => (
                    <SelectItem key={id} index={index} value={id} icon={isTested ? dotOf(tellingOf(id)) : undefined}>
                        {name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

function TestSelect({ session, className }: { session: StressSession; className?: string }) {

    const { draft, tests, waiting, isSaved, isOutdated, answer, pickTest } = session;

    const unsaved = draft && !isSaved ? [...waiting, draft] : waiting;

    return (
        <Select value={draft?.id} onValueChange={(id) => id !== draft?.id && pickTest(id)}>
            <SelectTrigger aria-label="Test" placeholder="No test yet" title={draft?.name} icon={dotOf(isOutdated ? undefined : answer)} className={className} />
            <SelectContent>
                {tests.map((test, index) => (
                    <SelectItem key={test.id} index={index} value={test.id} icon={dotOf(test)}>
                        {test.id === draft?.id ? draft.name : test.name}
                    </SelectItem>
                ))}
                {unsaved.map((test, index) => (
                    <SelectItem key={test.id} index={tests.length + index} value={test.id} icon={dots.none}>
                        {test.name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

function Header({ session, compact, onClose }: { session: StressSession; compact: boolean; onClose: () => void }) {

    const { block, draft, create } = session;

    const hasPart = !block && Boolean(session.part);

    const tools = (
        <TooltipGroup>
            <Tool label="New test" size="icon-compact" disabled={!hasPart || !draft} onClick={create}>
                <Plus />
            </Tool>
            <Tool label="Close stress test" size="icon-compact" onClick={onClose}>
                <X />
            </Tool>
        </TooltipGroup>
    );

    const choices = (variant: string) => (
        <>
            <div className="min-w-0 flex-1">
                <PartSelect session={session} className={variant} />
            </div>
            <div className="min-w-0 flex-1">
                <TestSelect session={session} className={variant} />
            </div>
        </>
    );

    // A sheet has no height to give away, so everything stands in one row.
    if (compact)
        return (
            <header className="flex h-10 shrink-0 items-center gap-1 border-b pr-1 pl-1.5">
                <h2 className="sr-only">Stress test</h2>
                {hasPart ? (
                    choices('w-full min-w-0')
                ) : (
                    <span className={cn('flex-1 pl-1.5 text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                        Stress test
                    </span>
                )}
                {tools}
            </header>
        );

    return (
        <header className="shrink-0 border-b">
            <div className="flex h-10 items-center pr-1 pl-3">
                <h2 className={cn('min-w-0 flex-1 truncate text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                    Stress test
                </h2>
                {tools}
            </div>
            {hasPart && <div className="flex gap-1.5 px-3 pb-2.5">{choices('w-full min-w-0')}</div>}
        </header>
    );
}

function PartRow({
    id,
    name,
    index,
    register,
    onPick,
}: {
    id: string;
    name: string;
    index: number;
    register: (index: number, element: HTMLElement | null) => void;
    onPick: (id: string) => void;
}) {

    const ref = useRef<HTMLButtonElement>(null);

    useRegisterFluidHoverItem(register, index, ref);

    return (
        <button
            ref={ref}
            type="button"
            className={cn('relative flex h-7 items-center gap-2 rounded-lg px-2 text-left text-foreground pointer-coarse:h-9', typeClass('body', 'compact'))}
            onClick={() => onPick(id)}
        >
            <Box size={14} className="shrink-0 text-muted-foreground" />
            <span className="truncate">{name}</span>
        </button>
    );
}

/** Nothing is selected and nothing was tested yet. */
function PartPicker({ session }: { session: StressSession }) {

    const ref = useRef<HTMLDivElement>(null);

    const hover = useFluidHover(ref, { gapClick: false });

    return (
        <div>
            <p className={cn('text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                Pick a part to test
            </p>
            <Note className="mt-0.5 mb-2">Click it in the model or choose it here. You get a first setup from how it joins the other parts.</Note>
            <div ref={ref} {...hover.handlers} className="relative -mx-2 flex flex-col">
                <FluidHoverHighlight hover={hover} className="rounded-lg" />
                {session.parts.map(({ id, name }, index) => (
                    <PartRow key={id} id={id} name={name} index={index} register={hover.registerItem} onPick={session.pickPart} />
                ))}
            </div>
        </div>
    );
}

const blocks: Record<StressBlock, { title: string; text: string }> = {
    empty: { title: 'There is no model yet', text: 'Describe what you want to build first. Its parts can be tested as soon as the first version is saved.' },
    drawing: { title: 'The model is still being drawn', text: 'A test needs the finished shape. It opens with the next saved version.' },
    older: { title: 'You are looking at an earlier version', text: 'Tests always run on the newest version of the design.' },
};

function Blocked({ title, text, action }: { title: string; text: string; action?: { name: string; run: () => void } }) {

    return (
        <div>
            <p className={cn('text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                {title}
            </p>
            <Note className="mt-0.5">{text}</Note>
            {action && (
                <Button variant="secondary" size="compact" className="mt-3" onClick={action.run}>
                    {action.name}
                </Button>
            )}
        </div>
    );
}

function SetupSkeleton() {

    return (
        <div aria-hidden className="flex flex-col gap-3">
            {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="flex h-5 items-center justify-between">
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="h-5 w-40" />
                </div>
            ))}
        </div>
    );
}

/** Which sections are open. Without an answer the setup is what there is to see; with one it makes room for it. */
function useSections(hasAnswer: boolean, picked: string | null) {

    const [open, setOpen] = useState<string[]>(hasAnswer ? [] : ['setup']);

    const [seen, setSeen] = useState({ hasAnswer, picked });

    if (seen.hasAnswer !== hasAnswer || seen.picked !== picked) {

        const rest = open.filter((one) => one !== 'setup');

        setSeen({ hasAnswer, picked });

        // A mark picked in the viewer opens the setup, where its settings are.
        if (picked || !hasAnswer) setOpen([...rest, 'setup']);
        else if (seen.hasAnswer !== hasAnswer) setOpen(rest);
    }

    return [open, setOpen] as const;
}

function Body({ session, compact }: { session: StressSession; compact: boolean }) {

    const { block, draft, part, answer, isOutdated, isRunning, isLoading } = session;

    const field = useStress((state) => state.run?.field);

    const picked = useStress((state) => state.picked);

    const [open, setOpen] = useSections(Boolean(answer), picked);

    let content: ReactNode;

    if (block) content = <Blocked {...blocks[block]} action={block === 'older' ? { name: 'Show the newest version', run: session.showLatest } : undefined} />;
    else if (isLoading) content = <SetupSkeleton />;
    else if (session.listProblem && !draft)
        content = (
            <Blocked
                title="The saved tests could not be loaded"
                text="They are not lost. Check the connection and try again."
                action={{ name: 'Try again', run: session.listProblem.retry }}
            />
        );
    else if (!draft || !part) content = session.problem ? null : <PartPicker session={session} />;
    else
        content = (
            <>
                {answer ? (
                    // The old answer stays readable, but it steps back until it belongs to the setup again.
                    <div className="flex flex-col gap-3 transition-opacity duration-160" style={{ opacity: isOutdated || isRunning ? 0.45 : 1 }} aria-busy={isRunning || undefined}>
                        <LiveVerdict test={draft} answer={answer} compact={compact} />
                        <View test={draft} answer={answer} field={field} isDrawn={Boolean(field) && !isRunning && !answer.stale} />
                    </div>
                ) : (
                    isRunning && <VerdictSkeleton />
                )}
                <Accordion type="multiple" value={open} onValueChange={toggle as (value: string[]) => void} className="-mx-2.5 w-auto max-w-none">
                    <AccordionItem value="setup" data-section="setup" highlight="trigger">
                        <AccordionTrigger>Setup</AccordionTrigger>
                        <AccordionContent>
                            <Setup key={draft.id} draft={draft} part={part} answer={answer} isSaved={session.isSaved} onRemove={() => session.remove(draft)} />
                        </AccordionContent>
                    </AccordionItem>
                    {answer && (
                        <AccordionItem value="details" data-section="details" highlight="trigger">
                            <AccordionTrigger>Details</AccordionTrigger>
                            <AccordionContent>
                                <Details answer={answer} />
                            </AccordionContent>
                        </AccordionItem>
                    )}
                </Accordion>
                <Note>An estimate for this part on its own. It leaves out screws, glue, welds, impact, heat, vibration, wear and how a print is filled.</Note>
            </>
        );

    const area = useRef<HTMLDivElement>(null);

    const isStill = useReducedMotion();

    // A section opens below the edge of the panel, so what was asked for is brought into view once it has unfolded.
    function toggle(next: string[]) {

        const opened = next.find((one) => !open.includes(one));

        setOpen(next);

        if (opened)
            window.setTimeout(() => {

                area.current?.querySelector('[data-section="' + opened + '"]')?.scrollIntoView({ block: 'nearest', behavior: isStill ? 'auto' : 'smooth' });
            }, 260);
    }

    const toTop = useEffectEvent((behavior: ScrollBehavior) => {

        area.current?.querySelector('[data-slot="scroll-area-viewport"]')?.scrollTo({ top: 0, behavior: isStill ? 'auto' : behavior });
    });

    useEffect(() => toTop('auto'), [draft?.id]);

    // Whoever runs a test wants to see its answer, which is at the top.
    useEffect(() => {

        if (isRunning) toTop('smooth');
    }, [isRunning]);

    return (
        // The panel is only as tall as it needs to be, so the viewport shrinks as a flex item: a percentage would have nothing to measure.
        <ScrollArea ref={area} className="flex min-h-0 flex-1 flex-col" viewportClassName="h-auto min-h-0 flex-1 overscroll-contain">
            {/* Counts as no width at all, because the scroll area would grow with the longest name and scroll sideways. */}
            <div className="flex w-0 min-w-full flex-col gap-3 p-3">{content}</div>
        </ScrollArea>
    );
}

/** Whole seconds since the calculation began. */
function Elapsed({ since }: { since: number }) {

    const [seconds, setSeconds] = useState(0);

    useEffect(() => {

        const tick = () => setSeconds(Math.floor((Date.now() - since) / 1000));

        tick();

        const timer = window.setInterval(tick, 250);

        return () => window.clearInterval(timer);
    }, [since]);

    return <span className="font-mono tabular-nums text-foreground">{seconds} s</span>;
}

/** The next step, always in the same place and of the same height. */
function Footer({ session, onAsk }: { session: StressSession; onAsk?: (prompt: string) => void }) {

    const { block, draft, part, answer, isOutdated, isRunning, isLoading, isOpening, missing, startedAt, start, cancel, undo, dismiss } = session;

    // Without a setup there is nothing to go back to, so that message stays until another try or another part.
    const problem: { message: string; retry?: () => void; isFinal?: boolean } | undefined =
        session.problem ?? (session.listProblem && { message: 'Could not check whether this answer still fits the part.', ...session.listProblem, isFinal: true });

    const placing = useStress((state) => state.placing);

    const units = useStress((state) => state.units);

    const set = useStress((state) => state.set);

    if (block || (!draft && !problem) || !part) return null;

    const isWaiting = Boolean(draft) && (!answer || isOutdated);

    let hint: ReactNode = null,
        action: ReactNode = null;

    if (placing) {

        hint = (
            <span className="text-foreground">
                {placing.id ? 'Click its new place on the part' : placing.type === 'hold' ? 'Click the face that is held' : 'Click the face that is pushed'}
            </span>
        );
        action = (
            <Button variant="secondary" onClick={() => set({ placing: null })}>
                Cancel
            </Button>
        );
    } else if (isRunning) {

        hint = (
            <>
                Calculating, <Elapsed since={startedAt} />
            </>
        );
        action = (
            <Button variant="secondary" onClick={cancel}>
                Cancel
            </Button>
        );
    } else if (isWaiting) {

        hint = missing ?? (answer ? (answer.stale ? 'This result is out of date' : 'The setup has changed') : 'Takes a few seconds');
        action = (
            <span className="flex shrink-0">
                {undo && (
                    <Button variant="ghost" onClick={undo}>
                        Undo
                    </Button>
                )}
                <Button variant="primary" disabled={Boolean(missing) || isLoading} onClick={start}>
                    {answer ? 'Run again' : 'Run test'}
                </Button>
            </span>
        );
    } else if (draft && answer) {

        hint = isOpening ? 'Loading the colors' : answer.author === 'agent' ? 'Tested by the agent' : 'Tested ' + when(answer.testedAt);
        action = onAsk && (
            <Button variant="secondary" leadingIcon={MessageSquareText} onClick={() => onAsk(askAbout({ ...answer, ...draft }, part.name, units))}>
                Ask the agent
            </Button>
        );
    }

    return (
        <footer className="shrink-0 border-t">
            {problem && (
                <div role="alert" className="flex items-start gap-2 px-3 py-2.5" style={{ background: 'color-mix(in srgb, #ef4444 12%, transparent)' }}>
                    <span aria-hidden className="mt-[5px] size-1.5 shrink-0 rounded-full bg-[#ef4444]" />
                    <p className={cn('min-w-0 flex-1 text-pretty text-foreground', typeClass('caption'))}>{problem.message}</p>
                    <span className="-my-1.5 -mr-2 flex shrink-0">
                        {/* A failed run is tried again with the button below. */}
                        {problem.retry && (problem.isFinal || !isWaiting) && (
                            <Button variant="ghost" onClick={problem.retry}>
                                Try again
                            </Button>
                        )}
                        {draft && !problem.isFinal && (
                            <Tool label="Dismiss" size="icon-compact" onClick={dismiss}>
                                <X />
                            </Tool>
                        )}
                    </span>
                </div>
            )}
            <div className="flex h-11 items-center justify-between gap-3 pr-2 pl-3">
                <p role="status" className={cn('min-w-0 truncate text-muted-foreground', typeClass('caption'))}>
                    {hint}
                </p>
                {action}
            </div>
        </footer>
    );
}
