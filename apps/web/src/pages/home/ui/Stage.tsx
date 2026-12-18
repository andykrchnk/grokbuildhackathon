import { useId, type ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

/**
 * The card's preview well: the viewport's stage colour under a drafting
 * grid, minor lines every 12px and major lines every 60px. Rendered models
 * and placeholder sketches sit on the same sheet.
 */
export function Stage({ children, className }: { children?: ReactNode; className?: string }) {

    // useId's colons are not safe inside url(#…) references.
    const id = 'stage' + useId().replace(/[^\w-]/g, '');

    return (
        <div className={cn('relative aspect-[16/10] overflow-hidden rounded-[7px] bg-(--stage)', className)}>
            <svg aria-hidden className="absolute inset-0 size-full text-foreground">
                <defs>
                    <pattern id={id + 'minor'} width="12" height="12" patternUnits="userSpaceOnUse">
                        <path d="M12 0H0V12" fill="none" stroke="currentColor" strokeOpacity="0.045" strokeWidth="1" />
                    </pattern>
                    <pattern id={id + 'major'} width="60" height="60" patternUnits="userSpaceOnUse">
                        <rect width="60" height="60" fill={`url(#${id}minor)`} />
                        <path d="M60 0H0V60" fill="none" stroke="currentColor" strokeOpacity="0.08" strokeWidth="1" />
                    </pattern>
                </defs>
                <rect width="100%" height="100%" fill={`url(#${id}major)`} />
            </svg>
            {children}
        </div>
    );
}
