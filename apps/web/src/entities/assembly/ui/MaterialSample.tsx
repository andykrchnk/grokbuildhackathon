import { useEffect, useRef, useState } from 'react';

import { useTheme } from '@/shared/components/theme';
import { cn } from '@/shared/lib/utils';

import type { Look } from '../model/look';

/** A small ball in the look of a material, drawn by the same shaders as the parts. */
export function MaterialSample({ look, size, className }: { look: Look; size: number; className?: string }) {

    const ref = useRef<HTMLCanvasElement>(null);

    const { dark } = useTheme();

    const [drawn, setDrawn] = useState(false);

    // Looks are made anew on every render; their content decides.
    const key = JSON.stringify(look);

    useEffect(() => {

        let current = true;

        void import('../model/sample')
            .then(({ drawSample }) => (current && ref.current ? drawSample(ref.current, JSON.parse(key) as Look, size, dark) : undefined))
            .then(() => current && setDrawn(true))
            .catch(() => undefined);

        return () => {

            current = false;
        };
    }, [key, size, dark]);

    return <canvas ref={ref} aria-hidden className={cn('shrink-0 rounded-full', className)} style={{ width: size, height: size, background: drawn ? undefined : look.color }} />;
}
