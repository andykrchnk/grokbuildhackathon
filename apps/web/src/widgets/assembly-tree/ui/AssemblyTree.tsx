import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Box, Eye, EyeOff, Focus } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { Tool } from '@/shared/components/tool';
import { FluidHoverHighlight } from '@/shared/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/shared/hooks/use-fluid-hover';
import { fontWeights } from '@/shared/lib/font-weight';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import type { Assembly, Component } from '@repo/types';

import { PartDetails } from './PartDetails';

type Group = Assembly['groups'][number];

type Register = (index: number, element: HTMLElement | null) => void;

const ChevronRight = fluidIcons['chevron-right'];

// Rows sit on the compact 28px step, so their text takes the compact body size.
const rowText = typeClass('body', 'compact');

function PartRow({ part, index, register }: { part: Component; index: number; register: Register }) {

    const ref = useRef<HTMLDivElement>(null);

    const isSelected = useAssembly((state) => state.selected === part.id);

    const isHidden = useAssembly((state) => state.hidden.includes(part.id));

    useRegisterFluidHoverItem(register, index, ref);

    // A part picked in the viewport scrolls into view in the list.
    useEffect(() => {

        if (isSelected) ref.current?.scrollIntoView({ block: 'nearest' });
    }, [isSelected]);

    const Visibility = isHidden ? EyeOff : Eye;

    return (
        <div
            ref={ref}
            className={cn(
                'group/part relative flex h-7 items-center rounded-lg',
                isSelected ? 'bg-fluid-accent/15 text-foreground' : isHidden ? 'text-muted-foreground' : 'text-foreground',
            )}
        >
            <button
                type="button"
                title={part.name + ' · ' + part.material}
                aria-pressed={isSelected}
                className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg pl-2 text-left transition-[color,font-variation-settings] duration-80', rowText)}
                style={{ fontVariationSettings: isSelected ? fontWeights.semibold : fontWeights.normal }}
                onClick={() => useAssembly.getState().select(part.id)}
                onDoubleClick={() => focusCamera(part.id)}
            >
                <Box size={14} className={cn('shrink-0', isSelected ? 'text-fluid-accent' : 'text-muted-foreground')} />
                <span className="truncate">{part.name}</span>
            </button>
            {isSelected && (
                <Tool label="Focus part" size="icon-compact" onClick={() => focusCamera(part.id)}>
                    <Focus />
                </Tool>
            )}
            <Tool
                className={isHidden ? '' : 'pointer-fine:opacity-0 group-hover/part:opacity-100 group-focus-within/part:opacity-100 focus-visible:opacity-100'}
                label={(isHidden ? 'Show ' : 'Hide ') + part.name}
                size="icon-compact"
                onClick={() => useAssembly.getState().toggle(part.id)}
            >
                <Visibility />
            </Tool>
        </div>
    );
}

function Branch({ group, index, register }: { group: Group; index: number; register: Register }) {

    const [open, setOpen] = useState(true);

    const ref = useRef<HTMLButtonElement>(null);

    useRegisterFluidHoverItem(register, index, ref);

    return (
        <div>
            <button
                ref={ref}
                type="button"
                aria-expanded={open}
                className={cn(
                    'relative flex h-7 w-full items-center gap-1.5 rounded-lg pl-1.5 text-left text-muted-foreground transition-colors duration-80 hover:text-foreground',
                    rowText,
                )}
                onClick={() => setOpen(!open)}
            >
                <motion.span className="flex shrink-0" initial={false} animate={{ rotate: open ? 90 : 0 }} transition={spring.moderate}>
                    <ChevronRight size={14} />
                </motion.span>
                <span className="truncate">{group.name}</span>
                {/* Centered over the parts' visibility toggles. */}
                <span className="ml-auto w-7 shrink-0 text-center font-mono tabular-nums">{group.components.length}</span>
            </button>
            {open && (
                <div className="ml-[13px] border-l pl-1">
                    {group.components.map((part, i) => (
                        <PartRow key={part.id} part={part} index={index + 1 + i} register={register} />
                    ))}
                </div>
            )}
        </div>
    );
}

function EmptyAssembly() {

    return <p className="px-3 pb-3 text-caption text-muted-foreground">No parts yet</p>;
}

function Tree({ groups }: { groups: Group[] }) {

    const ref = useRef<HTMLDivElement>(null);

    // One highlight for the whole tree: group headers and parts are one list.
    const hover = useFluidHover(ref, { gapClick: false });

    // Each group takes one index for its header and one per part, so indices
    // stay stable while groups collapse.
    let next = 0;

    const starts = groups.map((group) => {

        const start = next;

        next += 1 + group.components.length;

        return start;
    });

    return (
        <>
            <div ref={ref} {...hover.handlers} className="relative min-h-0 flex-1 overflow-auto p-1">
                <FluidHoverHighlight hover={hover} className="rounded-lg" />
                {groups.length === 1 && groups[0].name === 'Parts'
                    ? groups[0].components.map((part, index) => <PartRow key={part.id} part={part} index={index} register={hover.registerItem} />)
                    : groups.map((group, i) => <Branch key={group.name} group={group} index={starts[i]} register={hover.registerItem} />)}
            </div>
            <PartDetails />
        </>
    );
}

/** The body of the assembly window: the part tree and the selected part. */
export function AssemblyTree() {

    const model = useAssembly((state) => state.model);

    const groups = model?.assembly.groups ?? [];

    return groups.length ? <Tree groups={groups} /> : <EmptyAssembly />;
}
