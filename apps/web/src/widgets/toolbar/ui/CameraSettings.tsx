import { Popover } from '@base-ui/react/popover';
import { SlidersHorizontal } from 'lucide-react';

import { sensitivityRange, setCameraSensitivity, useCameraSensitivity, type CameraSensitivity } from '@/features/control-camera';
import { Elevated } from '@/shared/lib/elevated';
import { fontWeights } from '@/shared/lib/font-weight';
import { KeyCaps } from '@/shared/lib/key-cap';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Slider } from '@/shared/ui/slider';
import { Tooltip } from '@/shared/ui/tooltip';

const rows: { key: keyof CameraSensitivity; label: string; hint: string }[] = [
    { key: 'orbit', label: 'Orbit', hint: 'Left drag' },
    { key: 'zoom', label: 'Zoom', hint: 'Wheel or pinch' },
    { key: 'pan', label: 'Pan', hint: 'Right or Shift drag, two-finger scroll' },
];

// Blender's keys, listed under the sliders so they can be learned in place.
const shortcuts: { keys: readonly string[]; label: string }[] = [
    { keys: ['W', 'A', 'S', 'D'], label: 'Move' },
    { keys: ['Q', 'E'], label: 'Down, up' },
    { keys: ['Shift'], label: 'Move faster' },
    { keys: ['1', '3', '7'], label: 'Front, right, top' },
    { keys: ['Ctrl'], label: 'With 1 3 7: opposite side' },
    { keys: ['F'], label: 'Focus selection' },
    { keys: ['Home'], label: 'Frame the model' },
    { keys: ['X'], label: 'Stress test' },
];

const percent = (value: number) => Math.round(value * 100) + '%';

/** Camera sensitivity in a popover under the canvas tools: orbit, zoom and pan, saved per browser. */
export function CameraSettings() {

    const sensitivity = useCameraSensitivity();

    const changed = rows.some(({ key }) => sensitivity[key] !== 1);

    return (
        <Popover.Root>
            <Tooltip content="Camera sensitivity" side="bottom">
                <Popover.Trigger
                    render={
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Camera sensitivity"
                            className="h-8 w-8 max-[380px]:w-7 data-[popup-open]:bg-hover data-[popup-open]:text-foreground"
                        >
                            <SlidersHorizontal />
                        </Button>
                    }
                />
            </Tooltip>
            <Popover.Portal>
                <Popover.Positioner side="bottom" sideOffset={8} className="z-50">
                    <Popover.Popup className="outline-none transition-[opacity,transform] duration-160 ease-out data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 motion-reduce:transition-none">
                        <Elevated offset={2} shadowLevel={4} className="glass w-72 rounded-xl p-3">
                            <div className="mb-2 flex items-center justify-between">
                                <Popover.Title className={cn(typeClass('subtitle'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                                    Camera sensitivity
                                </Popover.Title>
                                <Button variant="ghost" size="compact" className="rounded-md" disabled={!changed} onClick={() => setCameraSensitivity(null)}>
                                    Reset
                                </Button>
                            </div>
                            <div className="flex flex-col gap-3">
                                {rows.map(({ key, label, hint }) => (
                                    <div key={key} className="flex flex-col gap-1">
                                        <div className={cn('flex items-baseline justify-between gap-2', typeClass('caption'))}>
                                            <span>{label}</span>
                                            <span className="font-mono tabular-nums text-muted-foreground">{percent(sensitivity[key])}</span>
                                        </div>
                                        <Slider
                                            size="compact"
                                            variant="scrubber"
                                            className="mb-0"
                                            label={label + ' sensitivity'}
                                            showValue={false}
                                            showHoverValue={false}
                                            min={sensitivityRange.min}
                                            max={sensitivityRange.max}
                                            step={sensitivityRange.step}
                                            value={sensitivity[key]}
                                            formatValue={percent}
                                            onChange={(value) => {

                                                if (typeof value === 'number') setCameraSensitivity({ [key]: value });
                                            }}
                                        />
                                        <p className={cn('text-muted-foreground', typeClass('micro'))}>{hint}</p>
                                    </div>
                                ))}
                            </div>
                            <div className="-mx-3 mt-3 border-t px-3 pt-3">
                                <p className={cn('mb-2', typeClass('caption'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                                    Keyboard
                                </p>
                                <dl className={cn('grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5', typeClass('caption'))}>
                                    {shortcuts.map(({ keys, label }) => (
                                        <div key={label} className="contents">
                                            <dt>
                                                <KeyCaps keys={keys} />
                                            </dt>
                                            <dd className="text-muted-foreground">{label}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                        </Elevated>
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    );
}
