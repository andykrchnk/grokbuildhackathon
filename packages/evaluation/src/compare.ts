import type { Objective } from '@repo/types';

/**
 * How far rounding alone moves a value, by unit. Angles and sizes depend on rotations that a design states with as few as six decimals.
 * This is no margin for the design: both are far below what can be built, and too small to show in a report with three decimals.
 */
const ROUNDING: Partial<Record<string, number>> = { deg: 2e-4, mm: 2e-4 };

/** The solver and the CAD mesh keep about seven digits of every number. */
const SINGLE_PRECISION = 1e-6;

/** Whether a measurement meets its target. A difference that rounding explains counts as equal, on both sides. */
export function meets(value: number, { operator, target, unit }: Pick<Objective, 'operator' | 'target' | 'unit'>) {

    const rounding = Math.max(ROUNDING[unit] ?? 0, Math.abs(target) * SINGLE_PRECISION);

    return operator === 'atLeast' ? value >= target - rounding : value <= target + rounding;
}
