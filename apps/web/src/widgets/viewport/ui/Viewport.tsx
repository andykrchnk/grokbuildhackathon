import { lazy, Suspense } from 'react';

const Scene = lazy(() => import('./Scene'));

export function Viewport({ grid }: { grid: boolean }) {

    return (
        <section className="relative flex-1 min-h-0 overflow-hidden bg-(--stage)">
            <Suspense fallback={<p className="absolute inset-0 grid place-items-center">Loading viewport…</p>}>
                <Scene grid={grid} />
            </Suspense>
        </section>
    );
}
