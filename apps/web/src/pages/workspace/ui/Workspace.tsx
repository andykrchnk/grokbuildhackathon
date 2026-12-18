import { motion, useReducedMotion } from 'motion/react';
import { useState, useSyncExternalStore, type ReactNode } from 'react';

import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { AssemblyTree } from '@/widgets/assembly-tree';
import { AgentPanel } from '@/widgets/agent-panel';
import { Toolbar } from '@/widgets/toolbar';
import { SimulationTimeline } from '@/widgets/simulation-timeline';
import { Viewport } from '@/widgets/viewport';

const compactQuery = '(width < 960px)';

function subscribeToWidth(notify: () => void) {

    const media = window.matchMedia(compactQuery);

    media.addEventListener('change', notify);

    return () => media.removeEventListener('change', notify);
}

function WorkspacePanel({ side, open, compact, children }: { side: 'left' | 'right'; open: boolean; compact: boolean; children: ReactNode }) {

    const reduced = useReducedMotion();

    const timing = compact ? spring.moderate : spring.slow;

    // Keep the content at its full width while the inside edge follows the viewport.
    return (
        <motion.div
            initial={false}
            inert={!open}
            animate={{ '--reveal': open ? 1 : 0 }}
            transition={reduced ? { duration: 0 } : open ? timing : timing.exit}
            className={cn(
                'flex shrink-0 overflow-clip max-w-(--panel-width) w-[calc(var(--panel-width)*var(--reveal))]',
                side === 'left' ? 'justify-end [--panel-width:clamp(212px,18vw,276px)]' : '[--panel-width:clamp(300px,25vw,400px)]',
                compact && 'absolute inset-y-0 z-20 bg-panel shadow-surface-6',
                compact && (side === 'left' ? 'left-0' : 'right-0'),
            )}
        >
            <div className="w-(--panel-width) shrink-0">{children}</div>
        </motion.div>
    );
}

export function Workspace() {

    const compact = useSyncExternalStore(
        subscribeToWidth,
        () => window.matchMedia(compactQuery).matches,
        () => false,
    );

    const reduced = useReducedMotion();

    const [grid, setGrid] = useState(true);

    const [left, setLeft] = useState(true);

    const [right, setRight] = useState(true);

    const [overlay, setOverlay] = useState<'assembly' | 'agent' | null>(null);

    const showLeft = compact ? overlay === 'assembly' : left;

    const showRight = compact ? overlay === 'agent' : right;

    const covered = compact && overlay !== null;

    return (
        <main className="h-dvh flex flex-col">
            <Toolbar
                grid={grid}
                onGrid={() => setGrid(!grid)}
                left={showLeft}
                right={showRight}
                onLeft={() => (compact ? setOverlay(showLeft ? null : 'assembly') : setLeft(!left))}
                onRight={() => (compact ? setOverlay(showRight ? null : 'agent') : setRight(!right))}
            />
            <div className="relative flex flex-1 min-h-0">
                <motion.button
                    type="button"
                    aria-label="Close panel"
                    inert={!covered}
                    initial={false}
                    animate={{ opacity: covered ? 1 : 0 }}
                    transition={reduced ? { duration: 0 } : covered ? spring.moderate : spring.moderate.exit}
                    className="absolute inset-0 z-10 bg-black/40 inert:pointer-events-none"
                    onClick={() => setOverlay(null)}
                />
                <WorkspacePanel open={showLeft} compact={compact} side="left">
                    <AssemblyTree />
                </WorkspacePanel>
                <div inert={covered} className="flex flex-1 flex-col min-w-0">
                    <Viewport grid={grid} />
                    <SimulationTimeline />
                </div>
                <WorkspacePanel open={showRight} compact={compact} side="right">
                    <AgentPanel />
                </WorkspacePanel>
            </div>
        </main>
    );
}
