import type { AgentModel } from '@repo/types';
import { cn } from '@/shared/lib/utils';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/shared/ui/combobox';
import { Input } from '@/shared/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';

import { SEARCH_FROM } from '../model/form';

import type { Ref } from 'react';

const matches = (item: { value: string; label: string }, query: string) => {

    const text = (item.label + ' ' + item.value).toLowerCase();

    // Every word on its own, so "gpt sol" finds "GPT-6.2 Sol".
    return query
        .toLowerCase()
        .split(/\s+/)
        .every((word) => text.includes(word));
};

/** Class of a list row with a model. A long name takes more lines, because the names of one model often differ only at the end. */
export const wholeName = 'h-auto py-1.75 [&>span]:whitespace-normal [&>span]:wrap-anywhere';

interface ModelSearchProps {
    id?: string;
    models: readonly AgentModel[];
    value: string;
    onChange: (id: string) => void;
    disabled?: boolean;
    /** The quiet field of the chat bar. */
    compact?: boolean;
}

/** A model out of hundreds: type a part of its name. */
export function ModelSearch({ id, models, value, onChange, disabled, compact }: ModelSearchProps) {

    const items = models.map((model) => ({ value: model.id, label: model.label }));

    return (
        <Combobox items={items} value={value} disabled={disabled} filter={matches} size={compact ? 'compact' : undefined} onValueChange={(next) => next && onChange(next)}>
            <ComboboxInput
                id={id}
                aria-label={compact ? 'AI model' : undefined}
                placeholder="Search models"
                variant={compact ? 'borderless' : undefined}
                className={compact ? 'w-44 max-w-full min-w-0' : undefined}
                // Opens on the name that is picked, ready to be typed over.
                onFocus={(event) => event.target.select()}
            />
            <ComboboxContent className={compact ? 'w-72' : undefined}>
                <ComboboxEmpty>No model with this name</ComboboxEmpty>
                <ComboboxList>
                    {(item) => {

                        const { value: model, label } = item as (typeof items)[number];

                        return (
                            <ComboboxItem key={model} value={model} className={cn(wholeName, !compact && 'min-h-9')}>
                                {label}
                            </ComboboxItem>
                        );
                    }}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}

interface ModelChoiceProps {
    id: string;
    /** False until the models were loaded once. The field is there from the start, so nothing moves. */
    loaded: boolean;
    /** There is no list, so the name is typed. */
    typed: boolean;
    /** The field to type in. */
    fieldRef?: Ref<HTMLInputElement>;
    models: readonly AgentModel[];
    value: string;
    onChange: (id: string) => void;
    disabled: boolean;
    invalid?: boolean;
}

/** A list for a few models, a search for many, and a plain field for a server that names none. */
export function ModelChoice({ id, loaded, typed, fieldRef, models, value, onChange, disabled, invalid }: ModelChoiceProps) {

    if (typed)
        return (
            <Input
                ref={fieldRef}
                id={id}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="qwen3:8b"
                aria-invalid={invalid ? true : undefined}
                // A disabled field would lose the keyboard of whoever pressed Enter in it.
                readOnly={disabled}
                value={value}
                onChange={(event) => onChange(event.target.value)}
            />
        );

    if (loaded && models.length >= SEARCH_FROM) return <ModelSearch id={id} models={models} value={value} disabled={disabled} onChange={onChange} />;

    return (
        <Select value={loaded ? value : ''} disabled={disabled || !loaded} onValueChange={onChange}>
            <SelectTrigger id={id} className="w-full" placeholder={value && !loaded ? value : 'Loads with the check'} />
            <SelectContent>
                {models.map((model, index) => (
                    <SelectItem key={model.id} index={index} value={model.id} className={cn(wholeName, 'min-h-9')}>
                        {model.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
