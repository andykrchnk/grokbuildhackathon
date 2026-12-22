import type { StressReport } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

/**
 * Why the figures are rougher than usual. They stand right under the verdict, so nobody reads one without the other.
 * `isMinor` when there is so much in reserve that they do not change it.
 */
export function Doubts({ doubts, isMinor }: { doubts: StressReport['figures']['doubts']; isMinor: boolean }) {

    if (!doubts.length) return null;

    return (
        <section
            aria-label={isMinor ? 'Good to know' : 'Read with care'}
            className={cn('rounded-lg px-2.5 py-2 transition-colors duration-160', isMinor ? 'bg-hover' : 'bg-[color-mix(in_srgb,#f59e0b_12%,transparent)]')}
        >
            <ul className="flex flex-col gap-1.5">
                {doubts.map(({ kind, text }) => (
                    <li key={kind + text} className={cn('flex gap-2 text-pretty text-foreground', typeClass('caption'))}>
                        <span aria-hidden className={cn('mt-[5px] size-1.5 shrink-0 rounded-full', isMinor ? 'bg-muted-foreground' : 'bg-[#f59e0b]')} />
                        {text}
                    </li>
                ))}
            </ul>
        </section>
    );
}
