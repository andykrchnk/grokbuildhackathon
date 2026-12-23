import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

const RESULTS = 'https://www.cursoraustria.com/results';

/** Where the pairs of leaves stand on the branch, in degrees from its foot. */
const PAIRS = [12, 36, 60, 84, 108];

const LEAF = 'M0 0C-2-1.8-2.2-5 0-7.6C2.2-5 2-1.8 0 0Z';

/** The left half of a laurel wreath: leaves on a circle that open towards the tip. */
function Branch({ className }: { className?: string }) {

    return (
        <svg width={20} height={40} viewBox="0 0 20 40" fill="currentColor" aria-hidden className={cn('shrink-0', className)}>
            {PAIRS.map((angle) => (
                <g key={angle} transform={`rotate(${angle} 21 20) translate(21 34.5)`}>
                    <path d={LEAF} transform="rotate(-58)" />
                    <path d={LEAF} transform="rotate(-118)" />
                </g>
            ))}
            <path d={LEAF} transform="rotate(130 21 20) translate(21 34.5) rotate(-90)" />
        </svg>
    );
}

/** What the project won, with a link to the results. They call the first place "Open", which says little to anybody who was not there. */
export function Award({ className }: { className?: string }) {

    return (
        <a
            href={RESULTS}
            target="_blank"
            rel="noopener noreferrer"
            className={cn('group flex w-fit items-center gap-2 rounded-lg text-foreground outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)', className)}
        >
            <Branch />
            <span className="flex flex-col text-center">
                <span className={typeClass('body')} style={{ fontVariationSettings: fontWeights.semibold }}>
                    1st place
                </span>
                <span
                    className={cn('text-muted-foreground underline-offset-4 transition-colors duration-80 group-hover:text-foreground group-hover:underline', typeClass('caption'))}
                >
                    Grok Build Hackathon Vienna
                </span>
            </span>
            <Branch className="-scale-x-100" />
        </a>
    );
}
