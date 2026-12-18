import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronsUpDown, LayoutGrid, Plus } from 'lucide-react';

import { useDesign, useDesigns, useCreateDesign } from '@/entities/workspace';
import { useConversation } from '@/features/send-prompt';
import { useShape } from '@/shared/lib/shape-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/shared/ui/dropdown';
import { MenuItem } from '@/shared/ui/menu-item';

/** The open project's name in the project bar, as a switcher: every project, New project and All projects. */
export function WorkspaceSwitcher() {

    const { design: designId } = useSearch({ from: '/' });

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const current = useDesign(designId);

    const live = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    const create = useCreateDesign();

    const list = designs.data ?? [];

    const checked = list.findIndex((design) => design.id === designId);

    const open = (id: string) => void navigate({ search: { design: id } });

    const label = current.data?.name ?? (designId ? 'Loading project…' : 'Choose a project');

    const shape = useShape();

    return (
        <>
            <DropdownMenu>
                <DropdownTrigger
                    aria-label={'Switch project, current: ' + (current.data?.name ?? 'none')}
                    className={cn(
                        'group/switch relative isolate flex h-8 min-w-0 max-w-[min(18rem,50vw)] items-center gap-1.5 px-2 text-muted-foreground outline-none transition-colors duration-80 hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-[popup-open]:text-foreground',
                        shape.button,
                    )}
                >
                    {/* A ghost button's surface: 1px inside the hit area with a same-color ring that collapses on press, held pressed while the menu is open. */}
                    <span
                        aria-hidden
                        className="absolute inset-px rounded-[inherit] bg-transparent shadow-[0_0_0_1px_transparent] transition-[box-shadow,background-color] [transition-duration:180ms,80ms] [transition-timing-function:cubic-bezier(0.23,1,0.32,1),ease] group-hover/switch:bg-hover group-hover/switch:shadow-[0_0_0_1px_var(--hover)] group-active/switch:bg-active group-active/switch:shadow-[0_0_0_0px_var(--active)] group-active/switch:[transition-duration:80ms,80ms] group-data-[popup-open]/switch:bg-active group-data-[popup-open]/switch:shadow-[0_0_0_1px_var(--active)]"
                    />
                    <h1 className={cn('relative min-w-0 truncate', typeClass('body'))}>{label}</h1>
                    <ChevronsUpDown className="relative size-3.5 shrink-0" aria-hidden />
                </DropdownTrigger>
                <DropdownContent align="start" sideOffset={8} checkedIndex={checked} className="min-w-64">
                    <DropdownLabel>{designs.isPending ? 'Loading projects…' : designs.isError ? 'Projects unavailable' : 'Projects'}</DropdownLabel>
                    {list.map((design, index) => (
                        <MenuItem
                            key={design.id}
                            index={index}
                            label={design.name}
                            checked={design.id === designId}
                            disabled={live && design.id !== designId}
                            onSelect={() => {

                                if (design.id !== designId) open(design.id);
                            }}
                        />
                    ))}
                    {designs.isError && <MenuItem index={list.length} label="Try again" onSelect={() => void designs.refetch()} />}
                    <DropdownSeparator />
                    <MenuItem
                        index={list.length + (designs.isError ? 1 : 0)}
                        icon={Plus}
                        label="Create project"
                        disabled={live || create.isPending}
                        onSelect={() => create.mutate(undefined, { onSuccess: (design) => open(design.id) })}
                    />
                    <MenuItem
                        index={list.length + (designs.isError ? 2 : 1)}
                        icon={LayoutGrid}
                        label="All projects"
                        disabled={live}
                        onSelect={() => void navigate({ search: {} })}
                    />
                </DropdownContent>
            </DropdownMenu>
            {create.error && (
                <p role="alert" className="absolute left-3 top-14 rounded-lg bg-panel px-3 py-2 text-caption">
                    {create.error.message}
                </p>
            )}
        </>
    );
}
