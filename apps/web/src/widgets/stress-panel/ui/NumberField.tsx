import { useId, useState, type KeyboardEvent, type Ref } from 'react';

import { readNumber } from '@/entities/stress';
import { cn } from '@/shared/lib/utils';
import { Input } from '@/shared/ui/input';

interface NumberFieldProps {
    label: string;
    id?: string;
    /** Nothing means that no value is set, which only an optional field allows. */
    value: number | undefined;
    unit?: string;
    min?: number;
    max?: number;
    optional?: boolean;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    ref?: Ref<HTMLInputElement>;
    onChange: (value: number | undefined) => void;
}

const write = (value: number | undefined) => (value === undefined ? '' : String(Number(value.toPrecision(4))));

/** A number with its unit in the field. Arrow keys change its second digit, with Shift the first one. */
export function NumberField({ label, value, unit, min = -Infinity, max = Infinity, optional, className, onChange, ref, ...props }: NumberFieldProps) {

    const hint = useId();

    /** What is typed, while it is typed. */
    const [text, setText] = useState<string | null>(null);

    const isValid = (next: number | undefined) => (next === undefined ? Boolean(optional) : Number.isFinite(next) && next >= min && next <= max);

    const isWrong = text !== null && !isValid(readNumber(text));

    // A number that is not taken says which ones are, in the place of the unit so that nothing moves.
    const allowed = Number.isFinite(max) ? min + ' to ' + max : min >= 0 ? 'Above 0' : 'A number';

    const note = isWrong ? allowed : unit;

    const type = (next: string) => {

        setText(next);

        const number = readNumber(next);

        if (isValid(number) && number !== value) onChange(number);
    };

    const nudge = (event: KeyboardEvent<HTMLInputElement>, way: 1 | -1) => {

        event.preventDefault();

        const from = value ?? 0;

        const step = 10 ** (Math.floor(Math.log10(Math.abs(from) || 1)) - (event.shiftKey ? 0 : 1));

        const next = Number((from + way * step).toPrecision(6));

        if (isValid(next)) {

            onChange(next);
            setText(null);
        }
    };

    return (
        <span className={cn('relative block min-w-0', className)}>
            <Input
                ref={ref}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                size="compact"
                aria-label={unit ? label + ' in ' + unit : label}
                aria-invalid={isWrong || undefined}
                aria-describedby={isWrong ? hint : undefined}
                value={text ?? write(value)}
                className="w-full font-mono tabular-nums"
                style={note ? { paddingRight: 'calc(' + note.length + 'ch + 16px)' } : undefined}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => type(event.currentTarget.value)}
                onBlur={() => setText(null)}
                onKeyDown={(event) => {

                    if (event.key === 'ArrowUp') nudge(event, 1);

                    if (event.key === 'ArrowDown') nudge(event, -1);

                    if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                }}
                {...props}
            />
            {note && (
                <span
                    id={hint}
                    aria-hidden={!isWrong || undefined}
                    className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center font-mono text-[length:var(--fs-caption-compact)] text-muted-foreground"
                >
                    {note}
                </span>
            )}
        </span>
    );
}
