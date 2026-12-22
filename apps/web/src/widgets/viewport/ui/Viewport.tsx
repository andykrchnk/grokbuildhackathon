import { lazy, Suspense } from 'react';
import { CatchBoundary, type ErrorComponentProps } from '@tanstack/react-router';
import { RotateCw } from 'lucide-react';

import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';

import type { GizmoPlacement, StageInset } from './Scene';

const Scene = lazy(() => import('./Scene'));

const uncovered: StageInset = {};

export interface ViewportProps {
    /** Whose test course and surroundings to show. */
    experimentId?: string;
    grid: boolean;
    gizmo?: GizmoPlacement;
    /** What large panels cover; the model moves to the middle of the rest. */
    inset?: StageInset;
}

/** Stands in for the stage alone, so the conversation and the run go on without it. */
function StageFailed({ error }: ErrorComponentProps) {

    // Without a graphics context a reload changes nothing until the browser's setting does.
    const graphics = /webgl/i.test(String(error));

    return (
        <div role="alert" className="absolute inset-0 grid place-items-center p-6">
            <div className="flex max-w-xs flex-col items-center gap-4 text-center">
                <div className="flex flex-col gap-1.5">
                    <p className={typeClass('body')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        The 3D view did not start
                    </p>
                    <p className={cn('text-pretty text-muted-foreground', typeClass('caption'))}>
                        {graphics
                            ? 'It needs WebGL. Turn on hardware acceleration in your browser, then reload.'
                            : 'Reload the page to try again. Your design and conversation are saved.'}
                    </p>
                </div>
                <Button variant="secondary" leadingIcon={RotateCw} onClick={() => window.location.reload()}>
                    Reload
                </Button>
            </div>
        </div>
    );
}

/** The 3D stage. It fills its positioned parent; the page floats its tools over it. */
export function Viewport({ experimentId, grid, gizmo = 'bottom-right', inset = uncovered }: ViewportProps) {

    return (
        <section className="absolute inset-0 overflow-hidden bg-(--stage)">
            <CatchBoundary getResetKey={() => 'stage'} errorComponent={StageFailed}>
                <Suspense fallback={<p className={cn('absolute inset-0 grid place-items-center text-muted-foreground', typeClass('caption'))}>Loading viewport…</p>}>
                    <Scene experimentId={experimentId} grid={grid} gizmo={gizmo} inset={inset} />
                </Suspense>
            </CatchBoundary>
        </section>
    );
}
