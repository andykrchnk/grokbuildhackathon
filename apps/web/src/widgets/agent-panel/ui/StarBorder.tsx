import { useRef, type CSSProperties, type FocusEvent, type ReactNode } from 'react';
import { motion, useAnimationFrame, useMotionValue, useReducedMotion, useTransform, type MotionValue } from 'motion/react';

import { cn } from '@/shared/lib/utils';

// Two comets ride the composer's rounded edge, corners included, half a lap
// apart. On load they sweep round quickly and slow down while they fade, so
// the eye lands on the box. Afterwards they only come back, slow and dim,
// while someone is typing in it. During voice they follow the sound: the louder it is,
// the brighter and faster they run.

/** Laps per second. */
const INTRO_SPEED = 0.9;

const REST_SPEED = 0.045;

/** Seconds for the intro speed to fall by a factor of e. */
const SLOWDOWN = 0.55;

/** Seconds after mount: wait for the page reveal, light up, hold, settle. */
const DELAY = 0.4;

const IGNITE = 0.25;

const HOLD = 1;

const SETTLE = 1.1;

/** Brightness while the field has focus. */
const FOCUSED = 0.7;

/** Brightness in silence while voice is on, and the laps per second that a loud voice adds. */
const VOICE_REST = 0.4;

const VOICE_SPEED = 0.55;

/** Seconds to ease towards a new focus state after the intro. */
const EASE = 0.3;

/** The composer's corner radius (rounded-2xl). */
const RADIUS = 16;

// Shows the children only in the band between the padding edge and the
// border edge, so the comets never tint the glass inside the composer.
// Both clips follow the rounded corners.
const ring: CSSProperties = {
    maskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
    maskClip: 'content-box, border-box',
    maskComposite: 'exclude',
    WebkitMaskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
    WebkitMaskClip: 'content-box, border-box',
    WebkitMaskComposite: 'xor',
};

const comet = 'radial-gradient(closest-side, var(--star-core), var(--star) 40%, transparent)';

function easeInOut(k: number) {

    return k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
}

/** Two comets on a rounded path `inset` px inside their layer, which is where the composer's edge runs. */
function Comets({ lap, inset, className }: { lap: MotionValue<number>; inset: number; className: string }) {

    const first = useTransform(lap, (value) => `${(value % 1) * 100}%`);

    const second = useTransform(lap, (value) => `${((value + 0.5) % 1) * 100}%`);

    const path = `inset(${inset}px round ${RADIUS}px)`;

    return (
        <>
            {[first, second].map((distance, index) => (
                <motion.span
                    key={index}
                    className={cn('absolute top-0 left-0', className)}
                    style={{ offsetPath: path, offsetDistance: distance, offsetRotate: 'auto', backgroundImage: comet }}
                />
            ))}
        </>
    );
}

export interface StarBorderProps {
    className?: string;
    /** How loud the voice is, from 0 to 1; only while voice is on. */
    voice?: MotionValue<number>;
    /** Another color than the accent, for who is being spoken about. */
    color?: string;
    children: ReactNode;
}

export function StarBorder({ className, voice, color, children }: StarBorderProps) {

    const reduce = useReducedMotion();

    const started = useRef<number | null>(null);

    const focused = useRef(false);

    // Where the comets sit while motion is reduced: on the top and bottom edges.
    const lap = useMotionValue(0.12);

    const level = useMotionValue(0);

    useAnimationFrame((time, delta) => {

        started.current ??= time;

        const age = (time - started.current) / 1000 - DELAY;

        const step = Math.min(delta, 64) / 1000;

        const loud = voice?.get() ?? 0;

        const target = voice ? VOICE_REST + (1 - VOICE_REST) * loud : focused.current ? FOCUSED : 0;

        const current = level.get();

        const intro = age < HOLD + SETTLE;

        if (age < 0) return;

        if (!intro && current < 0.005 && target === 0) {

            if (current !== 0) level.set(0);

            return;
        }

        if (age < HOLD) level.set(Math.min(1, age / IGNITE));
        else if (intro) level.set(1 + (target - 1) * easeInOut((age - HOLD) / SETTLE));
        else level.set(current + (target - current) * (1 - Math.exp(-step / (voice ? EASE / 4 : EASE))));

        if (!reduce) lap.set(lap.get() + (REST_SPEED + (INTRO_SPEED - REST_SPEED) * Math.exp(-age / SLOWDOWN) + VOICE_SPEED * loud) * step);
    });

    const onFocus = (event: FocusEvent) => {

        if (event.target instanceof HTMLTextAreaElement) focused.current = true;
    };

    const onBlur = (event: FocusEvent) => {

        if (event.target instanceof HTMLTextAreaElement) focused.current = false;
    };

    return (
        <div
            className={cn(
                // Light glass takes the plain accent; on dark the comet's head runs hotter, towards white.
                'relative [--star-core:var(--fluid-accent)] [--star:color-mix(in_oklab,var(--fluid-accent)_55%,transparent)]',
                'dark:[--star-core:color-mix(in_oklab,var(--fluid-accent)_45%,white)] dark:[--star:color-mix(in_oklab,var(--fluid-accent)_80%,transparent)]',
                className,
            )}
            style={color ? ({ '--star-core': color, '--star': `color-mix(in oklab, ${color} 70%, transparent)` } as CSSProperties) : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
        >
            {/* A soft halo just outside the edge; quieter on light surfaces, where it would read as a smudge. */}
            <div aria-hidden className="pointer-events-none absolute -inset-2 opacity-35 dark:opacity-60">
                <motion.div className="absolute inset-0 rounded-[24px] p-2" style={{ ...ring, opacity: level }}>
                    <Comets lap={lap} inset={8} className="h-6 w-40" />
                </motion.div>
            </div>
            {children}
            {/* The hairline itself, laid over the composer's own edge. */}
            <motion.div aria-hidden className="pointer-events-none absolute inset-0 rounded-2xl p-[1.5px]" style={{ ...ring, opacity: level }}>
                <Comets lap={lap} inset={0.75} className="h-2 w-32" />
            </motion.div>
        </div>
    );
}
