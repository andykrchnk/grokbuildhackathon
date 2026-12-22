import { Download, Focus, Grid2X2, ListTree, Rotate3d } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';

import { useAssembly } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { exportFormats, useExportModel } from '@/features/export-model';
import { useConversation } from '@/features/send-prompt';
import { useTheme } from '@/shared/components/theme';
import { Elevated } from '@/shared/lib/elevated';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { ariaKeyShortcuts } from '@/shared/lib/key-cap';
import { useShape } from '@/shared/lib/shape-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button, type ButtonProps } from '@/shared/ui/button';
import { DropdownContent, DropdownMenu, DropdownTrigger } from '@/shared/ui/dropdown';
import { MenuItem } from '@/shared/ui/menu-item';
import { Tooltip, TooltipGroup } from '@/shared/ui/tooltip';

import { CameraSettings } from './CameraSettings';

const Sun = fluidIcons.sun,
    Moon = fluidIcons.moon;

const toggled = 'aria-pressed:text-foreground aria-pressed:bg-hover';

// The icon swap recipe on opacity and scale: the arriving glyph takes the
// tier's full duration and the leaving one its exit, so an appear outlasts a disappear.
const shown = { opacity: 1, scale: 1 };

const hidden = { opacity: 0, scale: 0.6 };

const enter = { type: 'tween' as const, duration: spring.fast.duration, ease: 'easeOut' as const };

const leave = { type: 'tween' as const, ...spring.fast.exit, ease: 'easeIn' as const };

function Divider() {

    return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;
}

/** A ghost icon button sized to the pill, its tooltip below it and its name in both. */
function CanvasTool({ label, shortcut, className, children, ...props }: Omit<ButtonProps, 'shortcut'> & { label: string; shortcut?: string }) {

    return (
        <Tooltip content={label} shortcut={shortcut} side="bottom">
            <Button
                variant="ghost"
                size="icon"
                aria-label={label}
                aria-keyshortcuts={shortcut ? ariaKeyShortcuts(shortcut) : undefined}
                className={cn('h-8 w-8', className)}
                {...props}
            >
                {children}
            </Button>
        </Tooltip>
    );
}

/** Sun while dark, moon while light, crossfading in one cell so the slot never resizes. */
function ThemeGlyph({ dark }: { dark: boolean }) {

    return (
        <span className="grid size-4 place-items-center">
            <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={dark ? shown : hidden} transition={dark ? enter : leave}>
                <Sun />
            </motion.span>
            <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={dark ? hidden : shown} transition={dark ? leave : enter}>
                <Moon />
            </motion.span>
        </span>
    );
}

/** Downloads the shown design as STL or STEP. The tooltip carries progress and, for a few seconds, a failure. */
function ExportModel() {

    const experimentId = useConversation((state) => state.experimentId);

    const live = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    // Live sketches are approximate; only a built model has files to export.
    const built = useAssembly((state) => !!state.model && !('sketch' in state.model));

    // An earlier iteration in the viewport is the one to download, not the design as it is now.
    const iterationId = useAssembly(({ model, latest }) => (model && !('sketch' in model) && model.iterationId !== latest?.iterationId ? model.iterationId : undefined));

    const { exportModel, pending, error } = useExportModel();

    const [open, setOpen] = useState(false);

    const label = error ?? (pending ? 'Exporting model…' : 'Export model');

    const disabled = !experimentId || !built || live || pending;

    return (
        // The tooltip's trigger is a wrapper, so the button stays the menu's and a disabled button still names itself.
        <Tooltip content={label} side="bottom" forceOpen={open ? false : error ? true : undefined}>
            <span className="inline-flex">
                <DropdownMenu open={open} onOpenChange={setOpen} disabled={disabled}>
                    <DropdownTrigger
                        disabled={disabled}
                        render={
                            <Button variant="ghost" size="icon" aria-label={label} loading={pending} className="h-8 w-8">
                                <Download />
                            </Button>
                        }
                    />
                    <DropdownContent side="bottom" align="center" sideOffset={8} className="w-48">
                        {exportFormats.map((option, index) => (
                            <MenuItem
                                key={option.format}
                                index={index}
                                label={option.label}
                                onSelect={() => experimentId && exportModel({ experimentId, iterationId }, option.format)}
                            />
                        ))}
                    </DropdownContent>
                </DropdownMenu>
                <span role="status" className="sr-only">
                    {error ?? ''}
                </span>
            </span>
        </Tooltip>
    );
}

/** The canvas's floating tools: grid, camera, the assembly panel, export and the theme. */
export function CanvasTools({ grid, onGrid, assembly, onAssembly }: { grid: boolean; onGrid: () => void; assembly: boolean; onAssembly: () => void }) {

    const selected = useAssembly((state) => state.selected);

    const { dark, toggle } = useTheme();

    const shape = useShape();

    return (
        <Elevated
            offset={2}
            shadowLevel={4}
            role="group"
            aria-label="Canvas tools"
            className={cn('glass pointer-events-auto inline-flex h-10 w-max items-center gap-0.5 p-1', shape.container)}
        >
            <TooltipGroup>
                <CanvasTool label="Toggle grid" aria-pressed={grid} className={toggled} onClick={onGrid}>
                    <Grid2X2 />
                </CanvasTool>
                <CanvasTool label="Focus selection" disabled={!selected} onClick={() => focusCamera(selected)}>
                    <Focus />
                </CanvasTool>
                <CanvasTool label="Reset view" onClick={() => focusCamera(null)}>
                    <Rotate3d />
                </CanvasTool>
                <CameraSettings />
                <Divider />
                <CanvasTool label="Toggle assembly" aria-pressed={assembly} className={toggled} onClick={onAssembly}>
                    <ListTree />
                </CanvasTool>
                <ExportModel />
                <Divider />
                <CanvasTool label="Switch theme" shortcut="T" onClick={toggle}>
                    <ThemeGlyph dark={dark} />
                </CanvasTool>
            </TooltipGroup>
        </Elevated>
    );
}
