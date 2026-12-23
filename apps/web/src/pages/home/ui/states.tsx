import { Elevated } from '@/shared/lib/elevated';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Skeleton } from '@/shared/ui/skeleton';

import { GRID } from './ProjectGrid';
import { Stage } from './Stage';

// Name widths vary card to card so the placeholder reads as a set of names,
// not a repeated block.
const NAME_WIDTHS = ['w-40', 'w-28', 'w-44', 'w-32', 'w-36', 'w-24'];

/** Placeholder cards with the real cards' geometry: stage, name, meta line. */
export function ProjectGridSkeleton() {

    return (
        <div aria-busy className={GRID}>
            <span role="status" className="sr-only">
                Loading projects
            </span>
            {NAME_WIDTHS.map((width) => (
                <Elevated key={width} offset={2} shadowLevel={2} aria-hidden className="rounded-xl p-1">
                    <Stage>
                        <Skeleton className="absolute inset-x-[22%] inset-y-[20%] rounded-lg" />
                    </Stage>
                    {/* Each bar sits in a box of its text's line height, so the card
                        measures what the loaded card will. */}
                    <div className="flex flex-col gap-1 px-2 pt-2.5 pb-1.5">
                        <span className="flex h-5 items-center">
                            <Skeleton className={cn('h-3 max-w-full rounded-sm', width)} />
                        </span>
                        <span className="flex h-4 items-center justify-between">
                            <Skeleton className="h-2.5 w-20 rounded-sm" />
                            <Skeleton className="h-2.5 w-14 rounded-sm" />
                        </span>
                    </div>
                </Elevated>
            ))}
        </div>
    );
}

export function ProjectLoadError({ onRetry }: { onRetry: () => void }) {

    return (
        <Banner status="error" contrast="high">
            <BannerTitle>Couldn’t load your projects</BannerTitle>
            <BannerDescription>The server didn’t answer. Check that it’s running, then try again.</BannerDescription>
            <BannerActions>
                <BannerAction onClick={onRetry}>Try again</BannerAction>
            </BannerActions>
        </Banner>
    );
}

/** `personal`: the list is new because the account is, so it says how to begin. */
export function ProjectsEmpty({ personal = false }: { personal?: boolean }) {

    return <p className="text-muted-foreground text-caption">{personal ? 'No projects yet. Create one and describe what to build.' : 'No projects yet.'}</p>;
}
