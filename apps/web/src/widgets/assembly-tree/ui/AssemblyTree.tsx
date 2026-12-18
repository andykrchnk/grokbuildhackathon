import { useRef, useState } from 'react';
import { Box, Eye, EyeOff } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { Tool } from '@/shared/components/tool';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { useFluidHover } from '@/shared/hooks/use-fluid-hover';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import type { Assembly } from '@repo/types';

function Branch({ group }: { group: Assembly['groups'][number] }) {

    const [open, setOpen] = useState(true);

    const { selected, hidden, select, toggle } = useAssembly();

    const ref = useRef<HTMLDivElement>(null);

    const hover = useFluidHover(ref, { gapClick: false });

    const Chevron = fluidIcons[open ? 'chevron-down' : 'chevron-right'];

    return (
        <div>
            <button aria-expanded={open} className="flex h-8 gap-2 items-center px-1 w-full text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)}>
                <Chevron size={14} />
                {group.name}
            </button>
            {open && (
                <div ref={ref} {...hover.handlers} className="relative ml-3 border-l pl-1 grid gap-0.5">
                    <FluidHoverHighlight hover={hover} className="rounded-full bg-hover" />
                    {group.components.map(({ id, name }, i) => {

                        const isHidden = hidden.includes(id);

                        const Visibility = isHidden ? EyeOff : Eye;

                        return (
                            <div
                                key={id}
                                ref={(el) => hover.registerItem(i, el)}
                                className={
                                    'group/part flex items-center relative rounded-full ' +
                                    (selected === id ? 'bg-fluid-accent/15 text-blue-800 dark:text-blue-300' : isHidden ? 'text-muted-foreground' : 'text-foreground')
                                }
                            >
                                <button
                                    aria-pressed={selected === id}
                                    className="min-w-0 flex pl-2 h-8 gap-2 flex-1 items-center text-left"
                                    onClick={() => select(id)}
                                    onDoubleClick={() => focusCamera(id)}
                                >
                                    <Box size={15} className="text-muted-foreground shrink-0" />
                                    <span className="truncate">{name}</span>
                                </button>
                                <Tool
                                    className={isHidden ? '' : 'pointer-fine:opacity-0 group-hover/part:opacity-100 focus-visible:opacity-100 group-focus-within/part:opacity-100'}
                                    label={(isHidden ? 'Show ' : 'Hide ') + name}
                                    size="icon-compact"
                                    onClick={() => toggle(id)}
                                >
                                    <Visibility />
                                </Tool>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

export function AssemblyTree() {

    const selected = useAssembly((state) => state.selected);

    const model = useAssembly((state) => state.model);

    const groups = model?.assembly.groups ?? [];

    const parts = groups.flatMap((group) => group.components);

    const part = parts.find((item) => item.id === selected);

    return (
        <aside className="h-full border-r shrink-0 flex flex-col">
            <h2 className="h-11 shrink-0 flex items-center px-4">
                Assembly{' '}
                <span className="ml-auto text-muted-foreground text-caption">
                    {parts.length} {parts.length === 1 ? 'part' : 'parts'}
                </span>
            </h2>
            <div className="px-3 pb-3 overflow-auto flex-1 [scrollbar-gutter:stable]">
                {groups.map((group) => (
                    <Branch key={group.name} group={group} />
                ))}
            </div>
            {part && (
                <div className="border-t shrink-0 p-4 grid gap-2">
                    <h3>{part.name}</h3>
                    <span className="text-muted-foreground">{part.material}</span>
                </div>
            )}
        </aside>
    );
}
