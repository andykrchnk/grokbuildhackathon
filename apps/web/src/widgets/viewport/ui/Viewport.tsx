import { lazy, Suspense } from 'react';

import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

import type { GizmoPlacement } from './Scene';

const Scene = lazy(() => import('./Scene'));

/** The 3D stage. It fills its positioned parent; the page floats its tools over it. */
export function Viewport({ grid, gizmo = 'bottom-right', experimentId }: { experimentId?: string; grid: boolean; gizmo?: GizmoPlacement }) {

    return (
        <section className="absolute inset-0 overflow-hidden bg-(--stage)">
            <Suspense fallback={<p className={cn('absolute inset-0 grid place-items-center text-muted-foreground', typeClass('caption'))}>Loading viewport…</p>}>
                <Scene experimentId={experimentId} grid={grid} gizmo={gizmo} />
            </Suspense>
        </section>
    );
}
