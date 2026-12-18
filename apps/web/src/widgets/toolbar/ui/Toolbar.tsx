import { Focus, Grid2X2, Rotate3d } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { BrandMark } from '@/shared/components/brand-mark';
import { useTheme } from '@/shared/components/theme';
import { Tool } from '@/shared/components/tool';
import { env } from '@/shared/config/env';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { TooltipGroup } from '@/shared/ui/tooltip';

const Left = fluidIcons['panel-left'],
    Right = fluidIcons['panel-right'];

const toggled = 'aria-pressed:text-foreground aria-pressed:bg-hover';

function Divider() {

    return <span aria-hidden className="h-4 w-px bg-border self-center mx-1.5" />;
}

export function Toolbar({
    left,
    right,
    onLeft,
    onRight,
    grid,
    onGrid,
}: {
    grid: boolean;
    onGrid: () => void;
    left: boolean;
    right: boolean;
    onLeft: () => void;
    onRight: () => void;
}) {

    const name = useAssembly((state) => state.model?.assembly.name ?? 'Untitled design');

    const selected = useAssembly((state) => state.selected);

    const { dark, toggle } = useTheme();

    const Mode = dark ? fluidIcons.sun : fluidIcons.moon;

    return (
        <header className="flex items-center border-b bg-panel pl-3.5 pr-2 h-12 gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
                <BrandMark size={20} className="shrink-0 text-foreground" label={env.VITE_APP_NAME} />
                <span className="max-[640px]:hidden font-semibold tracking-[-0.01em] text-foreground">{env.VITE_APP_NAME}</span>
                <span aria-hidden className="max-[640px]:hidden text-muted-foreground">
                    /
                </span>
                <h1 className="max-[460px]:sr-only truncate text-body !font-normal text-muted-foreground">{name}</h1>
            </div>
            <div className="flex ml-auto shrink-0 items-center gap-0.5">
                <TooltipGroup>
                    <Tool label="Toggle grid" aria-pressed={grid} className={toggled} onClick={onGrid}>
                        <Grid2X2 />
                    </Tool>
                    <Tool label="Focus selection" disabled={!selected} onClick={() => focusCamera(selected)}>
                        <Focus />
                    </Tool>
                    <Tool label="Reset view" onClick={() => focusCamera(null)}>
                        <Rotate3d />
                    </Tool>
                    <Divider />
                    <Tool label="Toggle assembly" aria-pressed={left} className={toggled} onClick={onLeft}>
                        <Left />
                    </Tool>
                    <Tool label="Toggle agent" aria-pressed={right} className={toggled} onClick={onRight}>
                        <Right />
                    </Tool>
                    <Divider />
                    <Tool label="Switch theme (D)" onClick={toggle}>
                        <Mode />
                    </Tool>
                </TooltipGroup>
            </div>
        </header>
    );
}
