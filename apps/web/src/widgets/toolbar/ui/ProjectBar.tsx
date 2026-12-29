import { Link } from '@tanstack/react-router';

import { BrandLogo } from '@/shared/components/brand-logo';
import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { Elevated } from '@/shared/lib/elevated';
import { useShape } from '@/shared/lib/shape-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Tooltip } from '@/shared/ui/tooltip';

import { WorkspaceSwitcher } from './WorkspaceSwitcher';

/** The logo as a ghost button back to the project list. */
function HomeLink() {

    const shape = useShape();

    return (
        <Tooltip content="All projects" side="bottom">
            <Link
                to="/"
                search={{}}
                aria-label={env.VITE_APP_NAME + ', all projects'}
                className={cn(
                    'group/home relative isolate flex h-8 shrink-0 items-center px-2 outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring) max-[640px]:w-8 max-[640px]:justify-center max-[640px]:px-0',
                    shape.button,
                )}
            >
                {/* A ghost button's surface: 1px inside the hit area with a same-color ring that collapses on press. */}
                <span
                    aria-hidden
                    className="absolute inset-px rounded-[inherit] bg-transparent shadow-[0_0_0_1px_transparent] transition-[box-shadow,background-color] [transition-duration:180ms,80ms] [transition-timing-function:cubic-bezier(0.23,1,0.32,1),ease] group-hover/home:bg-hover group-hover/home:shadow-[0_0_0_1px_var(--hover)] group-active/home:bg-active group-active/home:shadow-[0_0_0_0px_var(--active)] group-active/home:[transition-duration:80ms,80ms]"
                />
                <BrandLogo className="h-[31px] max-[640px]:hidden" />
                <BrandMark size={24} className="relative shrink-0 min-[640px]:hidden" />
            </Link>
        </Tooltip>
    );
}

/** The workspace's top-left pill: the logo back home, then the open project as a switcher. */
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
