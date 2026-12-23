import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { Plus, Search } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';

import type { DesignRecord } from '@repo/types';
import { ProviderTool } from '@/features/connect-provider';
import { AccountMenu } from '@/features/sign-in';
import { BrandMark } from '@/shared/components/brand-mark';
import { useTheme } from '@/shared/components/theme';
import { Tool } from '@/shared/components/tool';
import { env } from '@/shared/config/env';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { KeyCap } from '@/shared/lib/key-cap';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';

import { ProjectGrid, type ProjectGridHandle } from './ProjectGrid';
import { ProjectGridSkeleton, ProjectLoadError, ProjectsEmpty } from './states';

export interface HomeScreenHandle {
    /** Where the focus belongs once the project that had it is gone. */
    focusTarget: () => HTMLElement | null;
}

export interface HomeScreenProps {
    ref?: Ref<HomeScreenHandle>;
    designs: DesignRecord[];
    status: 'loading' | 'error' | 'ready';
    /** Only this person sees the projects. */
    personal?: boolean;
    onOpen: (designId: string) => void;
    creating?: boolean;
    /** Why no project can be created right now. It stands next to the button. */
    full?: string;
    createError?: string;
    onCreate: () => void;
    /** Ask for a new name, or for a yes to deleting; the caller owns both dialogs. */
    onRename: (design: DesignRecord) => void;
    onDelete: (design: DesignRecord) => void;
    onRetry: () => void;
}

/** Past this many projects the list gets a filter field. */
const FILTER_FROM = 7;

const Sun = fluidIcons.sun,
    Moon = fluidIcons.moon;

// The theme glyphs crossfade in one cell. Tweens on the fast tier's tokens:
// the arriving glyph takes the full duration and the leaving one the exit,
// so an appear always outlasts a disappear.
const enter = { type: 'tween', duration: spring.fast.duration, ease: 'easeOut' } as const;

const leave = { type: 'tween', ...spring.fast.exit, ease: 'easeIn' } as const;

const glyphShown = { opacity: 1, scale: 1 };

function typing(target: EventTarget | null) {

    return target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest('input,textarea,select,[role="textbox"],[role="dialog"],[role="menu"]')));
}

function byLastEdit(a: DesignRecord, b: DesignRecord) {

    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
}

/**
 * Where the app opens: every project, newest edit first, and Create project.
 * Presentational: the caller supplies the designs and their load status, and
 * owns opening, creating, renaming and deleting.
 */
export function HomeScreen({ ref, designs, status, personal, onOpen, onCreate, onRename, onDelete, onRetry, creating, full, createError }: HomeScreenProps) {

    const { dark, toggle } = useTheme();

    const reduceMotion = useReducedMotion() ?? false;

    // Reduced motion keeps the fade and drops the scale.
    const glyphHidden = { opacity: 0, scale: reduceMotion ? 1 : 0.6 };

    const [query, setQuery] = useState('');

    const filterRef = useRef<HTMLInputElement>(null);

    const listRef = useRef<ProjectGridHandle>(null);

    const mainRef = useRef<HTMLElement>(null);

    // Deleting the last match or the last project leaves no card to go to.
    useImperativeHandle(ref, () => ({ focusTarget: () => listRef.current?.current() ?? filterRef.current ?? mainRef.current }));

    const sorted = useMemo(() => [...designs].sort(byLastEdit), [designs]);

    const filterable = status === 'ready' && sorted.length >= FILTER_FROM;

    const needle = filterable ? query.trim().toLowerCase() : '';

    const shown = needle ? sorted.filter((design) => design.name.toLowerCase().includes(needle)) : sorted;

    // N starts a project from anywhere on the page; / jumps to the filter.
    useEffect(() => {

        function shortcut(event: KeyboardEvent) {

            if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || typing(event.target)) return;

            if (event.key.toLowerCase() === 'n') {

                event.preventDefault();
                onCreate();
            } else if (event.key === '/' && filterRef.current) {

                event.preventDefault();
                filterRef.current.focus();
            }
        }

        window.addEventListener('keydown', shortcut);

        return () => window.removeEventListener('keydown', shortcut);
    }, [onCreate]);

    const reason = useId();

    const count = sorted.length === 1 ? '1 project' : `${sorted.length} projects`;

    return (
        <div className="min-h-dvh bg-background text-foreground">
            {/* Floating chrome, the way the workspace has it: the brand pill top
                left, the theme pill top right, 12px in from the corners. */}
            <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-start justify-between gap-3 p-3">
                <Elevated offset={2} shadowLevel={4} className="glass pointer-events-auto flex h-10 min-w-0 items-center rounded-xl p-1">
                    <span className="flex size-8 shrink-0 items-center justify-center">
                        <BrandMark size={20} className="text-foreground" label={env.VITE_APP_NAME} />
                    </span>
                    <span
                        aria-hidden
                        className={cn('truncate pr-3 pl-0.5 text-foreground max-[360px]:hidden', typeClass('body'))}
                        style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                        {env.VITE_APP_NAME}
                    </span>
                </Elevated>
                <Elevated offset={2} shadowLevel={4} className="glass pointer-events-auto flex h-10 shrink-0 items-center rounded-xl p-1">
                    <Tool label="Switch theme (T)" aria-keyshortcuts="T" className="h-8 w-8 rounded-lg" onClick={toggle}>
                        <span className="grid size-4">
                            <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={dark ? glyphShown : glyphHidden} transition={dark ? enter : leave}>
                                <Sun />
                            </motion.span>
                            <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={dark ? glyphHidden : glyphShown} transition={dark ? leave : enter}>
                                <Moon />
                            </motion.span>
                        </span>
                    </Tool>
                    <ProviderTool className="h-8 min-w-8 rounded-lg" />
                    <AccountMenu />
                </Elevated>
            </header>

            <main ref={mainRef} tabIndex={-1} className="px-3 outline-none sm:px-6">
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pt-20 pb-16 sm:pt-28">
                    <div className={cn('flex items-end justify-between gap-4', full && 'max-sm:flex-wrap max-sm:gap-y-3')}>
                        <div className={cn('flex min-w-0 flex-col gap-1', full && 'flex-1')}>
                            <h1 className={typeClass('display')}>Projects</h1>
                            <p className={cn('text-muted-foreground tabular-nums', typeClass('caption'))} aria-live="polite">
                                {status === 'loading' ? 'Loading…' : status === 'ready' && sorted.length > 0 ? `${count}, last edited first` : '\u00a0'}
                            </p>
                        </div>
                        {/* Left of the button. A phone has no room there, so it goes below. */}
                        {full && (
                            <p id={reason} className={cn('text-muted-foreground max-sm:order-last max-sm:w-full sm:py-2.5', typeClass('caption'))}>
                                {full}
                            </p>
                        )}
                        <Button
                            loading={creating}
                            disabled={Boolean(full)}
                            leadingIcon={Plus}
                            shortcut="N"
                            className="shrink-0 pointer-coarse:[&_kbd]:hidden"
                            aria-keyshortcuts="N"
                            aria-describedby={full && reason}
                            onClick={onCreate}
                        >
                            Create project
                        </Button>
                    </div>

                    {createError && <p role="alert">{createError}</p>}
                    {/* The title holds still; what loads fades in under it. */}
                    <div className="reveal-product flex flex-col gap-5">
                        {filterable && (
                            <div className="relative">
                                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    ref={filterRef}
                                    type="search"
                                    aria-label="Filter projects"
                                    aria-keyshortcuts="/"
                                    placeholder="Filter projects"
                                    value={query}
                                    className="pr-10 pl-9"
                                    onChange={(event) => setQuery(event.target.value)}
                                    onKeyDown={(event) => {

                                        if (event.key === 'ArrowDown' && shown.length > 0) {

                                            event.preventDefault();
                                            listRef.current?.focusFirst();
                                        } else if (event.key === 'Escape' && query) {

                                            event.preventDefault();
                                            setQuery('');
                                        }
                                    }}
                                />
                                {!query && (
                                    <KeyCap aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 pointer-coarse:hidden">
                                        /
                                    </KeyCap>
                                )}
                            </div>
                        )}

                        {status === 'loading' ? (
                            <ProjectGridSkeleton />
                        ) : status === 'error' ? (
                            <ProjectLoadError onRetry={onRetry} />
                        ) : sorted.length === 0 ? (
                            <div className="max-w-3xl">
                                <ProjectsEmpty personal={personal} />
                            </div>
                        ) : shown.length === 0 ? (
                            <Elevated offset={2} shadowLevel={2} className="rounded-xl px-4 py-8 text-center">
                                <p className="break-words text-muted-foreground">No projects match “{query.trim()}”.</p>
                                <Button variant="ghost" size="compact" className="mt-2" onClick={() => setQuery('')}>
                                    Clear filter
                                </Button>
                            </Elevated>
                        ) : (
                            <ProjectGrid ref={listRef} designs={shown} onOpen={onOpen} onRename={onRename} onDelete={onDelete} />
                        )}
                    </div>
                </div>
            </main>
        </div>
    );
}
