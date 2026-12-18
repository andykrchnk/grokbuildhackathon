import { ArrowRight, Box, MessageSquareText, Plus, Rotate3d, type LucideIcon } from 'lucide-react';

import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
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

const LOOP: { icon: LucideIcon; text: string }[] = [
    { icon: MessageSquareText, text: 'Describe a change to the assembly' },
    { icon: Box, text: 'The agent edits the model and simulates it' },
    { icon: Rotate3d, text: 'Open each iteration in the viewport' },
];

/** First run: what a project is, the loop it runs, and the one action. */
export function ProjectsEmpty({ onCreate }: { onCreate: () => void }) {

    return (
        <Elevated offset={2} shadowLevel={2} className="rounded-xl">
            <section aria-labelledby="home-empty-title" className="flex flex-col gap-6 px-5 py-6 sm:px-7 sm:py-8">
                <div className="flex max-w-[34rem] flex-col gap-1.5">
                    <h2 id="home-empty-title" className={typeClass('title')}>
                        Start your first project
                    </h2>
                    <p className="text-pretty text-muted-foreground">
                        A project holds one assembly and its conversation with the design agent. Each run reports a new iteration against the same objectives.
                    </p>
                </div>
                <ol className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-2">
                    {LOOP.map(({ icon: Icon, text }, index) => (
                        <li key={text} className="flex items-center gap-2 sm:contents">
                            {index > 0 && <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground max-sm:hidden" />}
                            <span className="flex min-w-0 items-center gap-2.5 sm:flex-1">
                                <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
                                    <Icon className="size-3.5" />
                                </span>
                                <span className={cn('text-balance text-foreground', typeClass('caption'))} style={{ fontVariationSettings: fontWeights.normal }}>
                                    {text}
                                </span>
                            </span>
                        </li>
                    ))}
                </ol>
                <div>
                    <Button leadingIcon={Plus} shortcut="N" aria-keyshortcuts="N" className="pointer-coarse:[&_kbd]:hidden" onClick={onCreate}>
                        Create project
                    </Button>
                </div>
            </section>
        </Elevated>
    );
}
