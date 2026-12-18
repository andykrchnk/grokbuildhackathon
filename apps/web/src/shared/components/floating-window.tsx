import { animate, motion, useDragControls, useMotionValue, useReducedMotion, type HTMLMotionProps } from 'motion/react';
import { GripVertical } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

import { Elevated } from '@/shared/lib/elevated';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Tooltip } from '@/shared/ui/tooltip';

// A window that floats over a full-screen canvas. It rests in the top-right
// corner and is dragged by its header, or moved with the arrow keys from the
// grip. It never leaves the viewport: the bounds follow the window's own size
// and the viewport's, and a stored position is clamped again on load. The
// offset from the resting corner is remembered per storage key.

interface Offset {
    x: number;
    y: number;
}

interface Bounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

const step = 16;

const largeStep = 64;

function readOffset(key: string): Offset {

    try {

        const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');

        if (value && typeof value === 'object' && 'x' in value && 'y' in value && typeof value.x === 'number' && typeof value.y === 'number') return { x: value.x, y: value.y };
    } catch {

        // A blocked or malformed store falls back to the resting corner.
    }

    return { x: 0, y: 0 };
}

function writeOffset(key: string, offset: Offset) {

    try {

        localStorage.setItem(key, JSON.stringify({ x: Math.round(offset.x), y: Math.round(offset.y) }));
    } catch {

        // Position memory is a convenience; the window still works without it.
    }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export interface FloatingWindowProps extends Omit<HTMLMotionProps<'section'>, 'title' | 'children'> {
    /** Accessible name of the window, also used in the grip's label. */
    label: string;
    /** localStorage key for the remembered position. */
    storageKey: string;
    /** Header content next to the grip; the whole header drags the window. */
    title: ReactNode;
    /** Header controls on the right. They never start a drag. */
    actions?: ReactNode;
    /** Space kept free along every viewport edge, in px. */
    gutter?: number;
    /** Distance of the resting position from the top edge, in px. */
    top?: number;
    children: ReactNode;
}

export const FloatingWindow = forwardRef<HTMLElement, FloatingWindowProps>(function FloatingWindow(
    { label, storageKey, title, actions, gutter = 12, top = 12, className, children, style, ...props },
    forwardedRef,
) {

    const ref = useRef<HTMLElement | null>(null);

    const controls = useDragControls();

    const reduced = useReducedMotion();

    const hint = useId();

    const [initial] = useState(() => readOffset(storageKey));

    const x = useMotionValue(initial.x);

    const y = useMotionValue(initial.y);

    const [bounds, setBounds] = useState<Bounds>({ left: -Infinity, right: 0, top: -Infinity, bottom: Infinity });

    const [dragging, setDragging] = useState(false);

    const measure = useCallback((): Bounds => {

        const element = ref.current;

        const width = document.documentElement.clientWidth;

        const height = document.documentElement.clientHeight;

        const box = { width: element?.offsetWidth ?? 0, height: element?.offsetHeight ?? 0 };

        return {
            left: Math.min(0, -(width - gutter * 2 - box.width)),
            right: 0,
            top: Math.min(0, gutter - top),
            bottom: Math.max(gutter - top, height - gutter - top - box.height),
        };
    }, [gutter, top]);

    // Keep the window inside the viewport whenever either of them changes size.
    const settle = useCallback(() => {

        const next = measure();

        setBounds(next);

        if (x.isAnimating() || y.isAnimating()) return;

        x.set(clamp(x.get(), next.left, next.right));
        y.set(clamp(y.get(), next.top, next.bottom));
    }, [measure, x, y]);

    useLayoutEffect(() => {

        settle();

        const element = ref.current;

        const observer = new ResizeObserver(settle);

        if (element) observer.observe(element);

        window.addEventListener('resize', settle);

        return () => {

            observer.disconnect();
            window.removeEventListener('resize', settle);
        };
    }, [settle]);

    // Where a keyboard move is heading. Quick presses stack on it instead of on
    // the window's position mid-glide, so no press is lost.
    const pending = useRef<Offset | null>(null);

    const moveTo = (target: Offset) => {

        const next = measure();

        const goal = { x: clamp(target.x, next.left, next.right), y: clamp(target.y, next.top, next.bottom) };

        const transition = reduced ? { duration: 0 } : spring.moderate;

        pending.current = goal;
        void animate(x, goal.x, transition);
        void animate(y, goal.y, transition);
        writeOffset(storageKey, goal);
    };

    const onGripKey = (event: KeyboardEvent<HTMLButtonElement>) => {

        const distance = event.shiftKey ? largeStep : step;

        const moves: Record<string, Offset> = {
            ArrowLeft: { x: -distance, y: 0 },
            ArrowRight: { x: distance, y: 0 },
            ArrowUp: { x: 0, y: -distance },
            ArrowDown: { x: 0, y: distance },
        };

        if (event.key === 'Home') {

            event.preventDefault();
            moveTo({ x: 0, y: 0 });

            return;
        }

        const move = moves[event.key];

        if (!move) return;

        event.preventDefault();

        const from = (x.isAnimating() || y.isAnimating()) && pending.current ? pending.current : { x: x.get(), y: y.get() };

        moveTo({ x: from.x + move.x, y: from.y + move.y });
    };

    const onHeaderDown = (event: PointerEvent<HTMLElement>) => {

        if (event.button !== 0 || (event.target as Element).closest('[data-window-action]')) return;

        setBounds(measure());
        controls.start(event);
    };

    useEffect(() => {

        if (!dragging) return;

        const previous = document.body.style.cursor;

        document.body.style.cursor = 'grabbing';

        return () => {

            document.body.style.cursor = previous;
        };
    }, [dragging]);

    return (
        <motion.section
            ref={(node) => {

                ref.current = node;

                if (typeof forwardedRef === 'function') forwardedRef(node);
                else if (forwardedRef) forwardedRef.current = node;
            }}
            aria-label={label}
            drag
            dragListener={false}
            dragControls={controls}
            dragMomentum={false}
            dragElastic={0}
            dragConstraints={bounds}
            onDragStart={() => setDragging(true)}
            onDragEnd={() => {

                setDragging(false);
                writeOffset(storageKey, { x: x.get(), y: y.get() });
            }}
            data-dragging={dragging || undefined}
            className={cn('group/window fixed z-30', className)}
            style={{ x, y, top, right: gutter, ...style }}
            {...props}
        >
            <Elevated offset={2} shadowLevel={dragging ? 6 : 4} className="glass flex max-h-[inherit] flex-col overflow-hidden rounded-xl transition-shadow duration-80">
                <header
                    onPointerDown={onHeaderDown}
                    onDoubleClick={(event) => {

                        if (!(event.target as Element).closest('[data-window-action]')) moveTo({ x: 0, y: 0 });
                    }}
                    className="flex h-10 shrink-0 touch-none items-center gap-1 pr-1 pl-1 select-none cursor-grab group-data-dragging/window:cursor-grabbing"
                >
                    <Tooltip content="Move" shortcut={['←', '→']}>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            aria-label={'Move ' + label}
                            aria-describedby={hint}
                            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
                            className="cursor-grab text-muted-foreground"
                            onKeyDown={onGripKey}
                        >
                            <GripVertical />
                        </Button>
                    </Tooltip>
                    <span id={hint} className="sr-only">
                        Drag the header, or use the arrow keys. Shift moves farther, Home returns the window to its corner.
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
                    {actions && (
                        <div data-window-action className="flex shrink-0 items-center">
                            {actions}
                        </div>
                    )}
                </header>
                {children}
            </Elevated>
        </motion.section>
    );
});
