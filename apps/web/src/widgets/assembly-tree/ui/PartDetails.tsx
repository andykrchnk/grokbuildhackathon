import { useEffect, useState, type ReactNode } from 'react';
import { Focus } from 'lucide-react';

import { describeLook, finishChoices, finishNames, MaterialSample, useAssembly, type Look } from '@/entities/assembly';
import { focusCamera } from '@/features/control-camera';
import { useConversation } from '@/features/send-prompt';
import { useMaterialEditor } from '@/features/set-material';
import { Tool } from '@/shared/components/tool';
import { fontWeights } from '@/shared/lib/font-weight';
import type { IconComponent } from '@/shared/lib/icon-context';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { ColorPickerPopover } from '@/shared/ui/color-picker';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';
import { changeMaterial, materialPresets, presetMaterial, type Component, type Finish, type Material, type MaterialPresetId } from '@repo/types';

/** Common colors of parts. The material's own color comes first in the picker. */
const swatches = [
    { color: '#f1f1ec', label: 'White' },
    { color: '#2b2d31', label: 'Black' },
    { color: '#c8402f', label: 'Red' },
    { color: '#e0b13a', label: 'Yellow' },
    { color: '#3d8a5c', label: 'Green' },
    { color: '#2f62bd', label: 'Blue' },
];

/** A part's color has no opacity: what a part is made of decides whether it is clear. */
const withoutAlpha = '[&>*>*:has([aria-label=Alpha])]:hidden [&>*>[aria-label=Alpha]]:hidden';

/** Dragging in the color picker saves once the pointer rests this long, in milliseconds. */
const COLOR_REST = 450;

const icons = new Map<string, IconComponent>();

/** A menu icon that shows a look. Kept per look, so a menu does not draw its samples again on every render. */
function sampleIcon(look: Look): IconComponent {

    const key = JSON.stringify(look);

    let icon = icons.get(key);

    if (!icon) {

        // Dragging a color makes many looks; none of the old ones is worth keeping.
        if (icons.size > 100) icons.clear();
        icon = () => <MaterialSample look={look} size={18} className="-my-1 -ml-0.5" />;
        icons.set(key, icon);
    }

    return icon;
}

/** Calls `onClose` when the menu around it leaves the page. */
function WhenClosed({ onClose }: { onClose: () => void }) {

    useEffect(() => onClose, [onClose]);

    return null;
}

interface MaterialEditorProps {
    part: Component;
    material: Material;
    /** The part's place in the model, which decides its color when the material has none. */
    index: number;
    locked: boolean;
    experimentId: string | undefined;
}

function MaterialEditor({ part, material: saved, index, locked, experimentId }: MaterialEditorProps) {

    const editor = useMaterialEditor(experimentId, part.id, saved);

    const { preview, cancel, apply } = editor;

    // The picker keeps its hue through gray and black as long as it gets its own words back.
    const [picked, setPicked] = useState({ value: '', color: '' });

    const chosen = editor.chosen ?? saved;

    const look = describeLook(chosen, index);

    const ownFinish = describeLook({ ...chosen, finish: undefined }, index).finish;

    const ownColor = describeLook(changeMaterial(chosen, { color: null }), index).color;

    const preset = materialPresets.find(({ name }) => name === chosen.name)?.id;

    const disabled = locked || !experimentId;

    // The part's own material keeps its color and finish while its row has the focus.
    const tryPreset = (id: MaterialPresetId) => preview(id === preset ? {} : { material: id });

    let second: ReactNode;

    if (editor.failed) {

        second = (
            <>
                <span role="alert" className={cn('min-w-0 flex-1 truncate text-destructive', typeClass('caption'))}>
                    {editor.failed.message}
                </span>
                <Button variant="ghost" size="compact" onClick={editor.retry}>
                    Try again
                </Button>
            </>
        );
    } else if (disabled) {

        second = (
            <span className={cn('truncate text-muted-foreground', typeClass('caption'))}>
                {locked ? 'Materials unlock when the run ends' : 'Open a design to change materials'}
            </span>
        );
    } else {

        second = (
            <>
                <Select size="compact" value={look.finish} onValueChange={(finish) => apply({ finish: finish === ownFinish ? null : (finish as Finish) })}>
                    <SelectTrigger variant="borderless" aria-label="Finish" title="Finish" className="-ml-2 w-fit" />
                    <SelectContent>
                        <WhenClosed onClose={cancel} />
                        {finishChoices(look).map((finish, i) => (
                            <SelectItem
                                key={finish}
                                index={i}
                                value={finish}
                                icon={sampleIcon(describeLook({ ...chosen, finish }, index))}
                                onPointerEnter={() => preview({ finish })}
                                onFocus={() => preview({ finish })}
                            >
                                {finishNames[finish]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <ColorPickerPopover
                    size="compact"
                    triggerLabel="Color"
                    triggerShowValue={false}
                    triggerShowRemove={look.color !== ownColor}
                    onTriggerRemove={() => apply({ color: null })}
                    triggerClassName="border-transparent"
                    aria-label={'Color of ' + part.name}
                    className={withoutAlpha}
                    value={picked.color === look.color ? picked.value : look.color}
                    onOpenChange={(open) => (open ? preview({}) : cancel())}
                    swatches={[{ color: ownColor, label: 'Material color' }, ...swatches]}
                    onValueChange={(value, { hex }) => {

                        const color = hex.slice(0, 7).toLowerCase();

                        setPicked({ value, color });

                        if (color !== look.color) apply({ color: color === ownColor ? null : color }, COLOR_REST);
                    }}
                />
            </>
        );
    }

    return (
        <>
            <div className="flex h-15 items-center gap-2.5">
                <MaterialSample look={describeLook(editor.shown ?? saved, index)} size={40} />
                <div className="grid min-w-0 flex-1 justify-items-start">
                    <h3 className={cn('max-w-full truncate text-foreground', typeClass('body'))} style={{ fontVariationSettings: fontWeights.semibold }}>
                        {part.name}
                    </h3>
                    <Select size="compact" value={preset} disabled={disabled} onValueChange={(id) => apply({ material: id as MaterialPresetId })}>
                        <SelectTrigger
                            variant="borderless"
                            placeholder={chosen.name}
                            aria-label="Material"
                            title={chosen.name}
                            className="-ml-2 w-fit max-w-full [&_[data-placeholder]]:text-foreground"
                        />
                        <SelectContent>
                            <WhenClosed onClose={cancel} />
                            {materialPresets.map(({ id, name }, i) => (
                                <SelectItem
                                    key={id}
                                    index={i}
                                    value={id}
                                    icon={sampleIcon(describeLook(presetMaterial(id), index))}
                                    onPointerEnter={() => tryPreset(id)}
                                    onFocus={() => tryPreset(id)}
                                >
                                    {name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <Tool label="Focus part" size="icon-compact" onClick={() => focusCamera(part.id)}>
                    <Focus />
                </Tool>
            </div>
            <div className="flex h-8 items-center justify-between gap-2 pb-1">{second}</div>
        </>
    );
}

/** The selected part: what it is made of, how its surface is finished and its color. */
export function PartDetails() {

    const selected = useAssembly((state) => state.selected);

    const model = useAssembly((state) => state.model);

    const experimentId = useConversation((state) => state.experimentId);

    const live = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    const part = model?.assembly.groups.flatMap((group) => group.components).find((item) => item.id === selected);

    const index = model?.parts.findIndex((item) => item.id === selected) ?? -1;

    const drawn = model?.parts[index];

    // Approximate parts have no material yet.
    const material = drawn && 'material' in drawn ? drawn.material : undefined;

    // The footer keeps its height with or without a selection, so picking a
    // part never resizes the window.
    return (
        <div className="flex h-[93px] shrink-0 flex-col border-t pr-1 pl-3">
            {part ? (
                <MaterialEditor
                    key={part.id}
                    part={part}
                    material={material ?? { name: part.material, density: 1, friction: 0 }}
                    index={Math.max(0, index)}
                    locked={live || !material}
                    experimentId={experimentId}
                />
            ) : (
                <div className="grid min-w-0 flex-1 content-center">
                    <span className={cn('truncate text-muted-foreground', typeClass('body'))}>No part selected</span>
                    <span className={cn('truncate text-muted-foreground', typeClass('caption'))}>Select a part to change its material</span>
                </div>
            )}
        </div>
    );
}
