import { useId, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronsUpDown, LayoutGrid, Pencil, Plus, Trash2 } from 'lucide-react';

import { useCreateDesign, useDesign, useDesigns, whyNoNewProject } from '@/entities/workspace';
import { useConversation } from '@/features/send-prompt';
import { useAccount } from '@/features/sign-in';
import { useShape } from '@/shared/lib/shape-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/shared/ui/dropdown';
import { MenuItem } from '@/shared/ui/menu-item';

import { ManageProjectDialogs, type ProjectAction } from './ManageProjectDialogs';

/** The open project's name in the project bar, as a switcher: every project, Rename and Delete for the open one, Create project and All projects. */
export function WorkspaceSwitcher() {

    const { design: designId } = useSearch({ from: '/' });

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const current = useDesign(designId);

    // The open project belongs to its run until that ends; leaving it does not stop the run.
    const live = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    const create = useCreateDesign();

    const account = useAccount();

    const [action, setAction] = useState<ProjectAction | null>(null);

    const list = designs.data ?? [];

    const full = whyNoNewProject(account?.role, list.length);

    const reason = useId();

    const checked = list.findIndex((design) => design.id === designId);

    const open = (id: string) => void navigate({ search: { design: id } });

    const label = current.data?.name ?? (designId ? 'Loading project…' : 'Choose a project');

    const shape = useShape();

    const project = current.data;

    // Rows are numbered in the order they show: projects, Try again, the open project's actions, then the rest.
    const actions = list.length + (designs.isError ? 1 : 0);

    const rest = actions + (project ? 2 : 0);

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
                    {/* A phone has room for a letter or two of it, which is worse than none. */}
                    <h1 className={cn('relative min-w-0 truncate max-[420px]:sr-only', typeClass('body'))}>{label}</h1>
                    <ChevronsUpDown className="relative size-3.5 shrink-0" aria-hidden />
                </DropdownTrigger>
                <DropdownContent align="start" sideOffset={8} checkedIndex={checked} className="max-h-[min(720px,var(--available-height))] min-w-64">
                    <DropdownLabel>{designs.isPending ? 'Loading projects…' : designs.isError ? 'Projects unavailable' : 'Projects'}</DropdownLabel>
                    {list.map((design, index) => (
                        <MenuItem
                            key={design.id}
                            index={index}
                            label={design.name}
                            checked={design.id === designId}
                            onSelect={() => {

                                if (design.id !== designId) open(design.id);
                            }}
                        />
                    ))}
                    {designs.isError && <MenuItem index={list.length} label="Try again" onSelect={() => void designs.refetch()} />}
                    {project && (
                        <>
                            <DropdownSeparator />
                            <MenuItem index={actions} icon={Pencil} label="Rename project…" disabled={live} onSelect={() => setAction({ kind: 'rename', design: project })} />
                            <MenuItem
                                index={actions + 1}
                                icon={Trash2}
                                label="Delete project…"
                                destructive
                                disabled={live}
                                onSelect={() => setAction({ kind: 'delete', design: project })}
                            />
                        </>
                    )}
                    <DropdownSeparator />
                    <MenuItem
                        index={rest}
                        icon={Plus}
                        label="Create project"
                        disabled={create.isPending || Boolean(full)}
                        aria-describedby={full && reason}
                        onSelect={() => create.mutate(undefined, { onSuccess: (design) => open(design.id) })}
                    />
                    {/* Under the label it explains. */}
                    {full && (
                        <DropdownLabel id={reason} className="pt-0 pl-8">
                            {full}
                        </DropdownLabel>
                    )}
                    <MenuItem index={rest + 1} icon={LayoutGrid} label="All projects" onSelect={() => void navigate({ search: {} })} />
                </DropdownContent>
            </DropdownMenu>
            {create.error && (
                <p role="alert" className="absolute left-3 top-14 rounded-lg bg-panel px-3 py-2 text-caption">
                    {create.error.message}
                </p>
            )}
            {/* Replaced, so Back does not lead to the project that is gone. */}
            <ManageProjectDialogs action={action} onClose={() => setAction(null)} onDeleted={() => void navigate({ search: {}, replace: true })} />
        </>
    );
}
