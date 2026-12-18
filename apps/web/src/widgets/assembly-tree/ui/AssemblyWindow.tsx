import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { FloatingWindow } from '@/shared/components/floating-window';
import { Tool } from '@/shared/components/tool';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { TooltipGroup } from '@/shared/ui/tooltip';

import { AssemblyTree } from './AssemblyTree';

interface AssemblyWindowProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Under 960px the window docks under the top bar instead of floating. */
    compact: boolean;
}

type SurfaceProps = Pick<AssemblyWindowProps, 'onOpenChange'>;

// Closing from inside the window would drop focus on the page: hand it back to
// whatever held it when the window opened (usually the toggle that opened it).
// A layout cleanup runs before the window leaves the DOM, while it still holds
// focus.
function useReturnFocus(ref: RefObject<HTMLElement | null>) {

    useLayoutEffect(() => {

        const node = ref.current;

        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        return () => {

            if (node?.contains(document.activeElement) && previous?.isConnected && !node.contains(previous)) previous.focus({ preventScroll: true });
        };
    }, [ref]);
}

function Heading() {

    const count = useAssembly((state) => state.model?.assembly.groups.reduce((total, group) => total + group.components.length, 0) ?? 0);

    return (
        <>
            <h2 className={cn('truncate text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                Assembly
            </h2>
            <span className={cn('ml-auto shrink-0 text-muted-foreground', typeClass('caption'))}>
                <span className="font-mono tabular-nums">{count}</span> {count === 1 ? 'part' : 'parts'}
            </span>
        </>
    );
}

function HideTool({ onOpenChange }: SurfaceProps) {

    return (
        <Tool label="Hide assembly" size="icon-compact" onClick={() => onOpenChange(false)}>
            <X />
        </Tool>
    );
}

function WideWindow({ onOpenChange }: SurfaceProps) {

    const ref = useRef<HTMLElement>(null);

    useReturnFocus(ref);

    return (
        <TooltipGroup>
            <FloatingWindow
                ref={ref}
                label="Assembly"
                storageKey="axial.assembly.window"
                top={12}
                gutter={12}
                className="w-68 max-h-[min(600px,calc(100dvh-148px))]"
                style={{ transformOrigin: 'top right' }}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98, transition: spring.moderate.exit }}
                transition={spring.moderate}
                title={<Heading />}
                actions={<HideTool onOpenChange={onOpenChange} />}
            >
                <AssemblyTree />
            </FloatingWindow>
        </TooltipGroup>
    );
}

function CompactPanel({ onOpenChange }: SurfaceProps) {

    const ref = useRef<HTMLElement>(null);

    useReturnFocus(ref);

    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {

        if (event.key !== 'Escape' || event.defaultPrevented) return;

        event.preventDefault();
        onOpenChange(false);
    };

    return (
        <TooltipGroup>
            <motion.section
                ref={ref}
                aria-label="Assembly"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8, transition: spring.moderate.exit }}
                transition={spring.moderate}
                onKeyDown={onKeyDown}
                className="fixed inset-x-3 top-[60px] z-30 flex max-h-[min(60dvh,520px)] flex-col"
            >
                <Elevated offset={2} shadowLevel={4} className="glass flex max-h-[inherit] min-h-0 flex-col overflow-hidden rounded-xl">
                    <header className="flex h-10 shrink-0 items-center gap-1 pr-1 pl-3">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                            <Heading />
                        </div>
                        <HideTool onOpenChange={onOpenChange} />
                    </header>
                    <AssemblyTree />
                </Elevated>
            </motion.section>
        </TooltipGroup>
    );
}

/**
 * The assembly's parts over the canvas: a draggable window on wide screens, a
 * panel docked under the top bar on narrow ones.
 */
export function AssemblyWindow({ open, onOpenChange, compact }: AssemblyWindowProps) {

    return (
        <AnimatePresence initial={false}>
            {open && (compact ? <CompactPanel key="compact" onOpenChange={onOpenChange} /> : <WideWindow key="wide" onOpenChange={onOpenChange} />)}
        </AnimatePresence>
    );
}
