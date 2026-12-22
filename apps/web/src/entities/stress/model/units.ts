export type StressUnits = 'newtons' | 'kilograms' | 'imperial';

export type Quantity = 'force' | 'torque' | 'stress' | 'length' | 'mass' | 'stiffness' | 'volume';

interface Unit {
    name: string;
    /** How many of it make one N, N·m, MPa, mm, g, N/mm or mm³. */
    per: number;
}

const POUND = 4.4482216;

const GRAVITY = 9.80665;

const INCH = 25.4;

const metric: Record<Quantity, Unit> = {
    force: { name: 'N', per: 1 },
    torque: { name: 'N·m', per: 1 },
    stress: { name: 'MPa', per: 1 },
    length: { name: 'mm', per: 1 },
    mass: { name: 'g', per: 1 },
    stiffness: { name: 'N/mm', per: 1 },
    volume: { name: 'cm³', per: 1e-3 },
};

export const units: Record<StressUnits, { name: string; of: Record<Quantity, Unit> }> = {
    newtons: { name: 'Newtons', of: metric },
    kilograms: {
        name: 'Kilograms',
        of: { ...metric, force: { name: 'kg', per: 1 / GRAVITY }, torque: { name: 'kg·cm', per: 100 / GRAVITY }, stiffness: { name: 'kg/mm', per: 1 / GRAVITY } },
    },
    imperial: {
        name: 'Imperial',
        of: {
            force: { name: 'lbf', per: 1 / POUND },
            torque: { name: 'lbf·ft', per: 1 / (POUND * INCH * 0.012) },
            stress: { name: 'psi', per: 145.0377 },
            length: { name: 'in', per: 1 / INCH },
            mass: { name: 'lb', per: 1 / 453.59237 },
            stiffness: { name: 'lbf/in', per: INCH / POUND },
            volume: { name: 'in³', per: 1 / INCH ** 3 },
        },
    },
};

/** Three digits that count, without an exponent, with thin spaces between thousands. */
export function formatNumber(value: number, digits = 3) {

    if (!Number.isFinite(value)) return '∞';

    if (!value) return '0';

    const size = Math.floor(Math.log10(Math.abs(value)));

    // Nobody has a use for a millionth of a unit.
    if (size < -4) return (value < 0 ? '−' : '') + '< 0.0001';

    const places = Math.max(0, digits - 1 - size);

    const text = Math.abs(Number(value.toPrecision(digits))).toFixed(Math.min(6, places));

    const [whole, rest] = text.split('.');

    const grouped = whole.length > 4 ? whole.replace(/\B(?=(\d{3})+$)/g, '\u2009') : whole;

    const tail = rest?.replace(/0+$/, '');

    return (value < 0 ? '−' : '') + grouped + (tail ? '.' + tail : '');
}

/** A value in the chosen units, split so that the unit can be set smaller. */
export function measure(quantity: Quantity, value: number, system: StressUnits) {

    const { name, per } = units[system].of[quantity];

    const converted = value * per;

    if (quantity === 'mass' && name === 'g' && converted >= 1000) return { value: formatNumber(converted / 1000), unit: 'kg' };

    if (quantity === 'stress' && name === 'psi' && converted >= 10_000) return { value: formatNumber(converted / 1000), unit: 'ksi' };

    return { value: formatNumber(converted), unit: name };
}

export function show(quantity: Quantity, value: number, system: StressUnits) {

    const { value: text, unit } = measure(quantity, value, system);

    return text + ' ' + unit;
}

/** A number for an editable field and back. */
export const toField = (quantity: Quantity, value: number, system: StressUnits) => Number((value * units[system].of[quantity].per).toPrecision(4));

export const fromField = (quantity: Quantity, value: number, system: StressUnits) => value / units[system].of[quantity].per;

const quantities = { N: 'force', 'N·m': 'torque', MPa: 'stress' } as const satisfies Record<string, Quantity>;

/** What everything that pushes adds up to is a force, a turning force or a pressure. */
export const quantityOf = (unit: keyof typeof quantities): Quantity => quantities[unit];

/** What a person typed: 2.5 and 2,5, also 1,000 and 1 000, with spaces and a real minus as they come from other places. */
export function readNumber(text: string) {

    const plain = text.replace(/[\s\u2009]/g, '').replace('−', '-');

    if (!plain) return undefined;

    // A comma before exactly three digits separates thousands here, as in the numbers of this app's language.
    return Number(/^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(plain) ? plain.replaceAll(',', '') : plain.replace(',', '.'));
}
