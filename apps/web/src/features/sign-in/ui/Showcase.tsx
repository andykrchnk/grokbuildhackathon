import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useReducedMotion, type MotionValue } from 'motion/react';
import { Check, Pause, Play } from 'lucide-react';

import { env } from '@/shared/config/env';
import { useTheme } from '@/shared/components/theme';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { CarouselDots } from '@/shared/ui/carousel-dots';
import { Elevated } from '@/shared/lib/elevated';

import craneDark from '../assets/crane-dark.webp';
import craneDarkSmall from '../assets/crane-dark-small.webp';
import craneLight from '../assets/crane-light.webp';
import craneLightSmall from '../assets/crane-light-small.webp';
import { exhibits } from '../model/showcase';
import { typed, TYPING } from '../model/timeline';

import type { Caption, Stage } from '../lib/stage';

/**
 * The first moment of the scene, half again as large as the frame. The stage drew them itself, in a frame of 1200 pixels at
 * the crane's `opening`. A change of the crane, the lamps or the floor needs new ones, or the machine jumps when the scene comes.
 */
const stills = {
    dark: { src: craneDark, srcSet: craneDarkSmall + ' 1000w, ' + craneDark + ' 1600w' },
    light: { src: craneLight, srcSet: craneLightSmall + ' 1000w, ' + craneLight + ' 1600w' },
};

const SIZES = '(min-width: 960px) min(132vh, 81vw), calc(69vh - 6rem)';

/** Runs once the page has nothing better to do, so the form is there first. */
function whenIdle(run: () => void) {

    if (typeof requestIdleCallback === 'undefined') {

        const timer = setTimeout(run, 300);

        return () => clearTimeout(timer);
    }

    const handle = requestIdleCallback(run, { timeout: 2000 });

    return () => cancelIdleCallback(handle);
}

function savesData() {

    return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/** Loads the scene behind the still picture and trades places with it. `undefined` until it is there, `null` when it never will be. */
function useStage(wanted: boolean, onDraw: (caption: Caption) => void) {

    const { dark } = useTheme();

    const root = useRef<HTMLDivElement>(null);

    const frame = useRef<HTMLDivElement>(null);

    const [stage, setStage] = useState<Stage | null>();

    // Whoever pauses keeps the scene, and whoever never wants it does not download it.
    const [asked, setAsked] = useState(wanted);

    if (wanted && !asked) setAsked(true);

    const latest = useRef({ dark, onDraw });

    useLayoutEffect(() => {

        latest.current = { dark, onDraw };
    });

    useEffect(() => {

        const whole = root.current,
            part = frame.current;

        if (!asked || !whole || !part) return;

        const controller = new AbortController();

        let opened: Stage | undefined;

        const observer = new ResizeObserver(measure);

        function measure() {

            const { width, height, left, top } = whole!.getBoundingClientRect();

            const box = part!.getBoundingClientRect();

            if (width && box.width) opened?.resize({ width, height }, { x: box.left - left, y: box.top - top, width: box.width, height: box.height });
        }

        function fail() {

            const over = opened;

            opened = undefined;
            // Also when it happens while the scene still loads, so it does not come after all.
            controller.abort();
            observer.disconnect();
            setStage(null);
            // Back to the still picture below, softly, because the machine may stand differently in it.
            void over?.canvas.animate({ opacity: 0 }, { duration: 240, easing: 'ease', fill: 'forwards' }).finished.finally(() => {

                over.canvas.remove();
                over.dispose();
            });
        }

        async function open() {

            try {

                const { createStage } = await import('../lib/stage');

                opened = await createStage(
                    {
                        urls: exhibits.map(({ url }) => url),
                        dark: latest.current.dark,
                        simple: matchMedia('(pointer: coarse) and (max-width: 1023px)').matches,
                        onDraw: (caption) => latest.current.onDraw(caption),
                        onFail: fail,
                    },
                    controller.signal,
                );
                opened.canvas.className = 'absolute inset-0 size-full';
                measure();
                whole!.append(opened.canvas);
                observer.observe(whole!);
                observer.observe(part!);
                // Both show the same, so nobody sees the change. Only then the machine moves.
                await opened.canvas.animate({ opacity: [0, 1] }, { duration: 320, easing: 'ease' }).finished;

                if (!controller.signal.aborted) setStage(opened);
            } catch {

                if (!controller.signal.aborted) fail();
            }
        }

        const cancel = whenIdle(() => void open());

        return () => {

            cancel();
            controller.abort();
            observer.disconnect();
            opened?.canvas.remove();
            opened?.dispose();
            setStage(undefined);
        };
    }, [asked]);

    useLayoutEffect(() => stage?.setDark(dark), [stage, dark]);
    useEffect(() => (wanted ? stage?.play() : stage?.pause()), [stage, wanted]);

    return { root, frame, stage };
}

/** The request in the words of whoever asked, letter by letter. Its room is kept, so nothing moves while it grows. */
function Request({ children, letters }: { children: string; letters: MotionValue<string> }) {

    return (
        <p className={cn('relative text-pretty', typeClass('body'))}>
            <span className="opacity-0">{children}</span>
            <motion.span aria-hidden className="absolute inset-0">
                {letters}
            </motion.span>
        </p>
    );
}

/** Machines that people made here, being built and at work: a live scene over a still picture of its first moment. */
export function Showcase({ className }: { className?: string }) {

    const { dark } = useTheme();

    const calm = useReducedMotion() === true;

    const [playing, setPlaying] = useState(() => !calm && !savesData());

    const [act, setAct] = useState(0);

    const [passed, setPassed] = useState(false);

    const letters = useMotionValue(exhibits[0].request);

    const note = useMotionValue(exhibits[0].note);

    const progress = useMotionValue(0);

    const { root, frame, stage } = useStage(playing, (caption) => {

        const { request } = exhibits[caption.act];

        setAct(caption.act);
        setPassed(caption.note.passed === true);
        // The opening starts with the finished machine, so its request is there already.
        letters.set(caption.time < 0 ? request : typed(request, caption.time, TYPING));
        note.set(caption.note.text);
        progress.set(caption.progress);
    });

    const failed = stage === null;

    const exhibit = exhibits[failed ? 0 : act];

    useEffect(() => {

        if (!failed) return;

        letters.set(exhibits[0].request);
        note.set(exhibits[0].note);
    }, [failed, letters, note]);

    return (
        <section aria-label={'Machines made with ' + env.VITE_APP_NAME} className={cn('overflow-hidden', className)}>
            <div ref={root} role="img" aria-label={exhibit.alt} className="absolute inset-0">
                <div className="relative mx-auto h-full max-w-[100rem]">
                    <div
                        ref={frame}
                        className="absolute bottom-1 left-[46%] size-[min(100vw,calc(46svh-4rem))] -translate-x-1/2 beside:top-[max(47%,13.5rem)] beside:bottom-auto beside:left-[72%] beside:size-[min(88dvh,calc(100dvh-6rem),54vw)] beside:-translate-y-1/2"
                    >
                        <img
                            {...stills[dark ? 'dark' : 'light']}
                            sizes={SIZES}
                            alt=""
                            // The picture ends in the middle of the floor, and this end must not show.
                            className="absolute -inset-1/4 size-[150%] max-w-none mask-radial-from-80% mask-radial-[closest-side]"
                        />
                    </div>
                </div>
            </div>
            {/* On a phone the title begins where the floor ends. */}
            <div aria-hidden className="absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-(--stage) to-transparent beside:hidden" />
            <div className="pointer-events-none absolute inset-x-0 bottom-5 mx-auto flex max-w-[100rem] justify-end px-6 *:pointer-events-auto beside:bottom-9 beside:px-[max(3rem,5vw)]">
                <Elevated offset={2} shadowLevel={4} className="glass flex w-fit flex-col gap-1 rounded-xl p-1 min-[960px]:w-[min(33rem,46vw)] min-[960px]:rounded-2xl">
                    {/* A phone has no room for it next to the machine. */}
                    <div className="hidden px-3 pt-2.5 min-[960px]:block">
                        <Request letters={letters}>{exhibit.request}</Request>
                    </div>
                    <div className="flex h-7 items-center gap-1.5 pl-2.5 max-[359px]:pl-0 min-[960px]:h-8 min-[960px]:pr-0.5 min-[960px]:pl-3">
                        <span className="flex min-w-[5.5rem] items-center gap-1.5 font-mono text-[12px] leading-4 text-muted-foreground tabular-nums max-[359px]:hidden">
                            <motion.span>{note}</motion.span>
                            {passed && <Check aria-hidden size={14} className="text-(--success)" />}
                        </span>
                        {!failed && (
                            <div className="ml-auto flex items-center gap-1">
                                {stage && (
                                    <CarouselDots
                                        aria-label="Machines"
                                        count={exhibits.length}
                                        value={act}
                                        progress={progress}
                                        getLabel={(i) => exhibits[i].name}
                                        onValueChange={(i) => stage.show(i)}
                                        className="max-[959px]:hidden"
                                    />
                                )}
                                <Button
                                    type="button"
                                    size="icon-compact"
                                    variant="ghost"
                                    aria-label={playing ? 'Pause the animation' : 'Play the animation'}
                                    onClick={() => setPlaying(!playing)}
                                >
                                    {playing ? <Pause /> : <Play />}
                                </Button>
                            </div>
                        )}
                    </div>
                </Elevated>
            </div>
        </section>
    );
}
