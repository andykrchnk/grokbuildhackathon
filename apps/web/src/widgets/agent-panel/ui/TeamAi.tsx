import { useRef } from 'react';
import { Plus } from 'lucide-react';

import type { ProviderId, TeamAgent } from '@repo/types';
import { openProviderDialog, SEARCH_FROM, wholeName } from '@/features/connect-provider';
import { aiOf, AS_LEAD, hasWords, type AiGroup, type AiOption } from '@/features/send-prompt';
import { cn } from '@/shared/lib/utils';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from '@/shared/ui/combobox';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger } from '@/shared/ui/select';

// Which AI an agent of the team runs on: the one of the lead, a model of any that is connected, or one that is connected from here.

const LIKE_LEAD = 'Same model as the lead';

/** Opens the window for one more AI. Like the ID of the lead's model it has no slash, so no option has it. */
const CONNECT = '+';

const CONNECT_LABEL = 'Connect another AI…';

const row = cn(wholeName, 'min-h-9');

/** How long a list or a window may take to close, in milliseconds. */
const CLOSING = 1000;

/** Tries with every frame until it is done. The last try, after which nobody waits any longer, is `late`. */
function eachFrame(attempt: (late: boolean) => boolean) {

    const since = performance.now();

    const next = () => {

        const late = performance.now() - since > CLOSING;

        if (!attempt(late) && !late) requestAnimationFrame(next);
    };

    requestAnimationFrame(next);
}

/**
 * Opens the window for one more AI once the list of a control is closed and the keyboard is back at the control. So the list
 * does not lie on top of the window, and the window gives the keyboard back to the control.
 */
function connectFrom(control: HTMLElement, onConnected: (provider: ProviderId) => void) {

    eachFrame((late) => {

        // The window of the team was closed meanwhile.
        if (!control.isConnected) return true;

        const closed = control.getAttribute('aria-expanded') !== 'true' && document.activeElement === control;

        if (!closed && !late) return false;

        openProviderDialog(undefined, { team: true, onConnected });

        return true;
    });
}

/** The models of a new AI can turn the list into a search. Then the control that opened the window is gone, and the new one gets the keyboard. */
function takeBack(place: HTMLElement) {

    eachFrame(() => {

        const active = document.activeElement;

        if (!place.isConnected || place.contains(active)) return true;

        const dialog = active?.closest('[role="dialog"]');

        // The window has it until it is closed.
        if (dialog && !dialog.contains(place)) return false;

        place.querySelector<HTMLElement>('[role="combobox"]')?.focus({ preventScroll: true });

        return true;
    });
}

interface OptionRowProps {
    index: number;
    value: string;
    label: string;
    /** What the closed control says. Select reads it from here; the list shows the label. */
    children: string;
}

function OptionRow({ index, value, label }: OptionRowProps) {

    return (
        <SelectItem index={index} value={value} className={row}>
            {label}
        </SelectItem>
    );
}

interface PickerProps {
    /** Says whose AI it is. */
    label: string;
    groups: readonly AiGroup[];
    value: string;
    onPick: (id: string, control: HTMLElement | null) => void;
}

/** A few models, each under the name of its AI. */
function AiList({ label, groups, value, onPick }: PickerProps) {

    const control = useRef<HTMLButtonElement>(null);

    const options = groups.flatMap((group) => group.options);

    const places = new Map(options.map((option, index) => [option, index + 1]));

    const rows = (group: AiGroup) =>
        group.options.map((option) => (
            <OptionRow key={option.id} index={places.get(option) ?? 0} value={option.id} label={option.label}>
                {option.closed}
            </OptionRow>
        ));

    return (
        <Select value={value} onValueChange={(id) => onPick(id, control.current)}>
            <SelectTrigger ref={control} aria-label={label} title={options.find((option) => option.id === value)?.closed} className="w-full min-w-0" />
            <SelectContent>
                <SelectItem index={0} value={AS_LEAD} className={row}>
                    {LIKE_LEAD}
                </SelectItem>
                {groups.map((group, index) =>
                    group.heading ? (
                        <SelectGroup key={group.provider ?? index} aria-label={group.heading} className="flex flex-col gap-0.5">
                            <SelectLabel className="pt-2 pb-1">{group.heading}</SelectLabel>
                            {rows(group)}
                        </SelectGroup>
                    ) : (
                        rows(group)
                    ),
                )}
                <SelectSeparator />
                <SelectItem index={options.length + 1} value={CONNECT} icon={Plus} className={row}>
                    {CONNECT_LABEL}
                </SelectItem>
            </SelectContent>
        </Select>
    );
}

interface Found {
    value: string;
    /** What the field says once it is picked. */
    label: string;
    row: string;
}

const foundOf = ({ id, closed, full }: AiOption): Found => ({ value: id, label: closed, row: full });

/** What was typed never hides the way to one more AI, also when no model has that name. */
const matches = ({ value, row: text }: Found, query: string) => value === CONNECT || hasWords(text + ' ' + value, query);

/** Hundreds of models: type a part of the name, of the model or of its AI. */
function AiSearch({ label, groups, value, onPick }: PickerProps) {

    const control = useRef<HTMLInputElement>(null);

    const items: Found[] = [
        { value: AS_LEAD, label: LIKE_LEAD, row: LIKE_LEAD },
        ...groups.flatMap((group) => group.options.map(foundOf)),
        { value: CONNECT, label: CONNECT_LABEL, row: CONNECT_LABEL },
    ];

    return (
        <Combobox items={items} value={value} filter={matches} onValueChange={(id) => id && onPick(id, control.current)}>
            <ComboboxInput
                ref={control}
                aria-label={label}
                placeholder="Search models"
                title={items.find((item) => item.value === value)?.label}
                // Opens on the name that is picked, ready to be typed over.
                onFocus={(event) => event.target.select()}
            />
            <ComboboxContent>
                <ComboboxList>
                    {(item) => {

                        const { value: id, row: text } = item as Found;

                        return (
                            <ComboboxItem key={id} value={id} icon={id === CONNECT ? Plus : undefined} className={row}>
                                {text}
                            </ComboboxItem>
                        );
                    }}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}

export interface AgentAiProps {
    agent: Pick<TeamAgent, 'name' | 'provider' | 'model'>;
    groups: readonly AiGroup[];
    onChange: (choice: AiOption['choice']) => void;
}

/** The AI of one agent, as one control. Always there, because one more AI is connected from here. */
export function AgentAi({ agent, groups, onChange }: AgentAiProps) {

    const place = useRef<HTMLDivElement>(null);

    const many = groups.reduce((sum, group) => sum + group.options.length, 0) > SEARCH_FROM * 2;

    const join = (provider: ProviderId) => {

        onChange({ provider, model: undefined });

        if (place.current) takeBack(place.current);
    };

    const pick = (id: string, control: HTMLElement | null) => {

        if (id === CONNECT) {

            if (control) connectFrom(control, join);

            return;
        }

        const option = groups.flatMap((group) => group.options).find((one) => one.id === id);

        onChange(option?.choice ?? { provider: undefined, model: undefined });
    };

    const Picker = many ? AiSearch : AiList;

    return (
        <div ref={place} className="min-w-0">
            <Picker label={'AI model of ' + agent.name} groups={groups} value={aiOf(agent, groups)} onPick={pick} />
        </div>
    );
}
