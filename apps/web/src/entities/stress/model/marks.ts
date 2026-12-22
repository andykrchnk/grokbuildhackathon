import type { Hold, Load, StressRun, StressTest, Vector3 } from '@repo/types';

import { formatNumber, show, type StressUnits } from './units.ts';

/** A hold or a load as the viewer marks it on the part. Points are in mm in the part's own frame. */
export interface StressMark {
    id: string;
    type: 'hold' | 'load';
    kind: Hold['kind'] | Load['kind'];
    at: Vector3;
    /** Every place it acts at, when there are more than one. */
    all: Vector3[];
    /** What it is, such as "Held by Deck". */
    label: string;
    /** How strong a load is, in the chosen units. */
    size?: string;
    /** Force in N or torque in N·m along the axes of the part. A pressure pushes against the face instead. */
    push?: Vector3;
    /** From the calculation; unknown until the test has run. */
    normal?: Vector3;
    axis?: Vector3;
}

const holdNames: Record<Hold['kind'], string> = { fixed: 'Held still', slides: 'Slides', rests: 'Rests' };

const loadNames: Record<Load['kind'], string> = { force: 'Force', spot: 'Force on a spot', pressure: 'Pressure', torque: 'Twist' };

export const markName = (mark: Hold | Load) =>
    mark.label ?? ('force' in mark || 'torque' in mark || 'pressureMPa' in mark ? loadNames[(mark as Load).kind] : holdNames[(mark as Hold).kind]);

export const length = ({ x, y, z }: Vector3) => Math.hypot(x, y, z);

export function sizeOf(load: Load, units: StressUnits, times = 1) {

    if (load.kind === 'pressure') return show('stress', load.pressureMPa * times, units);

    return load.kind === 'torque' ? show('torque', length(load.torque) * times, units) : show('force', length(load.force) * times, units);
}

/** Marks of a test. Those that have not moved since the calculation stand where the face really is. */
export function marksOf(test: StressTest, run: StressRun | null, units: StressUnits, times = 1): StressMark[] {

    const known = new Map(run?.report.partId === test.partId ? [...run.report.holds, ...run.report.loads].map((mark) => [mark.id, JSON.stringify(mark.on)]) : []);

    const place = ({ id, on }: Hold | Load) => {

        const found = known.get(id) === JSON.stringify(on) ? run!.report.figures.places.find((one) => one.id === id) : undefined;

        return { at: on[0], all: on, ...(found && { normal: found.normal, axis: found.axis }) };
    };

    return [
        ...test.holds.map((hold): StressMark => ({ id: hold.id, type: 'hold', kind: hold.kind, label: markName(hold), ...place(hold) })),
        ...test.loads.map((load): StressMark => ({
            id: load.id,
            type: 'load',
            kind: load.kind,
            label: markName(load),
            size: sizeOf(load, units, times),
            ...(load.kind !== 'pressure' && { push: load.kind === 'torque' ? load.torque : load.force }),
            ...place(load),
        })),
    ];
}

/** Whether two setups give the same calculation. A name or a rule only changes the verdict. */
export function sameCalculation(a: StressTest, b: StressTest) {

    const key = ({ partId, grade, allowance, holds, loads, gravity }: StressTest) =>
        JSON.stringify([partId, grade, allowance, holds.map(({ id, on, kind }) => [id, on, kind]), loads.map(({ label: _, ...load }) => load), gravity], (_, value: unknown) =>
            // The server may give keys back in another order.
            value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1))) : value,
        );

    return key(a) === key(b);
}

/** A short label for the load slider, such as "×1.5". */
export const showTimes = (times: number) => '×' + formatNumber(times, times < 10 ? 2 : 3);
