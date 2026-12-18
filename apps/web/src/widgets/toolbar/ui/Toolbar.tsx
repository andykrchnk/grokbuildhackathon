import { Focus, Grid2X2, Rotate3d } from 'lucide-react';

import { useAssembly } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { useTheme } from '@/shared/components/theme';
import { Tool } from '@/shared/components/tool';
import { env } from '@/shared/config/env';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { TooltipGroup } from '@/shared/ui/tooltip';

const Left = fluidIcons['panel-left'],
    Right = fluidIcons['panel-right'];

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
        <header className="flex items-center border-b px-3 h-12 gap-2 shrink-0">
            <svg width="23" height="23" className="shrink-0" viewBox="0 0 32 32" fill="var(--fluid-accent)" role="img" aria-label={env.VITE_APP_NAME}>
                <path d="M1 27 14 4h6L7 27zm10 0 11-19 9 19h-7l-3-7-4 7z" />
            </svg>
            <h1 className="max-[460px]:sr-only truncate ml-1 text-body">{name}</h1>
            <div className="flex ml-auto shrink-0">
                <TooltipGroup>
                    <Tool label="Toggle grid" aria-pressed={grid} className="aria-pressed:text-foreground" onClick={onGrid}>
                        <Grid2X2 />
                    </Tool>
                    <Tool label="Focus selection" disabled={!selected} onClick={() => focusCamera(selected)}>
                        <Focus />
                    </Tool>
                    <Tool label="Reset view" onClick={() => focusCamera(null)}>
                        <Rotate3d />
                    </Tool>
                    <span aria-hidden className="h-4 w-px bg-border self-center mx-2" />
                    <Tool label="Toggle assembly" aria-pressed={left} className="aria-pressed:text-foreground" onClick={onLeft}>
                        <Left />
                    </Tool>
                    <Tool label="Toggle agent" aria-pressed={right} className="aria-pressed:text-foreground" onClick={onRight}>
                        <Right />
                    </Tool>
                    <Tool label="Switch theme (D)" onClick={toggle}>
                        <Mode />
                    </Tool>
                </TooltipGroup>
            </div>
        </header>
    );
}
