import { Link } from '@tanstack/react-router';

import { useConversation } from '@/features/send-prompt';
import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { useShape } from '@/shared/lib/shape-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Tooltip } from '@/shared/ui/tooltip';

import { WorkspaceSwitcher } from './WorkspaceSwitcher';

/** The mark and app name, as a ghost button back to the project list. Held while a run streams, like the switcher's All projects. */
function HomeLink() {

    const shape = useShape();

    const live = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    const name = env.VITE_APP_NAME;

    return (
        <Tooltip content={live ? 'Stop the run to leave' : 'All projects'} side="bottom">
            <Link
                to="/"
                search={{}}
                aria-label={name + ', all projects'}
                aria-disabled={live || undefined}
                onClick={(event) => {

                    if (live) event.preventDefault();
                }}
                className={cn(
                    'group/home relative isolate flex h-8 shrink-0 items-center gap-1.5 pr-2 pl-1.5 text-foreground outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring) aria-disabled:cursor-default max-[640px]:w-8 max-[640px]:justify-center max-[640px]:px-0',
                    shape.button,
                )}
            >
                {/* A ghost button's surface: 1px inside the hit area with a same-color ring that collapses on press. */}
                <span
                    aria-hidden
                    className="absolute inset-px rounded-[inherit] bg-transparent shadow-[0_0_0_1px_transparent] transition-[box-shadow,background-color] [transition-duration:180ms,80ms] [transition-timing-function:cubic-bezier(0.23,1,0.32,1),ease] group-hover/home:bg-hover group-hover/home:shadow-[0_0_0_1px_var(--hover)] group-active/home:bg-active group-active/home:shadow-[0_0_0_0px_var(--active)] group-active/home:[transition-duration:80ms,80ms] group-aria-disabled/home:bg-transparent group-aria-disabled/home:shadow-none"
                />
                <BrandMark size={20} className="relative shrink-0" />
                <span className={cn('relative whitespace-nowrap max-[640px]:hidden', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                    {name}
                </span>
            </Link>
        </Tooltip>
    );
}

/** The workspace's top-left pill: the mark and app name back home, then the open project as a switcher. */
export function ProjectBar({ replay = false }: { replay?: boolean }) {

    const shape = useShape();

    return (
        <Elevated offset={2} shadowLevel={4} className={cn('glass pointer-events-auto inline-flex h-10 w-max max-w-full items-center gap-0.5 p-1', shape.container)}>
            <HomeLink />
            <span aria-hidden className={cn('shrink-0 select-none text-muted-foreground max-[640px]:hidden', typeClass('body'))}>
                /
            </span>
            {replay ? <span className="truncate px-2 text-caption text-muted-foreground">Saved replay</span> : <WorkspaceSwitcher />}
        </Elevated>
    );
}
