import { judgeStress, roundSafety, showSafety, type StressFigures, type StressTest, type StressVerdict } from '@repo/types';

import { formatNumber, quantityOf, show, type StressUnits } from './units.ts';

export type StressOutcome = 'pass' | 'fail' | 'rough';

/** A test is never more than an estimate, and a rough one never counts as a pass. */
export const outcomeNames: Record<StressOutcome, string> = { pass: 'Estimated pass', fail: 'Estimated fail', rough: 'Rough estimate' };

type Tested = Pick<StressTest, 'requiredSafety' | 'maxDeflectionMm'> & { figures: StressFigures };

export interface StressJudgement extends StressVerdict {
    outcome: StressOutcome;
    /** One plain sentence about what the numbers mean. */
    sentence: string;
}

/** For a sentence: rounded the same way as the large number in the panel, without the zeros at its end. */
export function saySafety(value: number) {

    const shown = showSafety(value);

    return shown.includes('.') ? String(Number(shown)) : shown;
}

/** Just over a limit still reads as over it, never as right at it. */
const over = (share: number) => Math.max(1.01, share);

/** How many times the load is more than the part takes. */
export const showOverload = (share: number) => formatNumber(over(share));

/** How much of a limit is used up. Beyond all of it two digits would be off by up to five percent. */
export function showShare(share: number) {

    if (share < 0.001) return '< 0.1%';

    return (share > 1 ? formatNumber(over(share) * 100) : formatNumber(share * 100, 2)) + '%';
}

function say(test: Tested, verdict: StressVerdict, units: StressUnits, times: number) {

    const { figures, requiredSafety, maxDeflectionMm } = test;

    const { strength, buckling } = { strength: figures.strength, buckling: verdict.buckling };

    const breaks = strength.brittle ? 'cracks' : 'bends for good';

    const failed = verdict.rules.filter(({ passed }) => !passed).map(({ id }) => id);

    // The same digits as in the large number, unless those say nothing.
    const share = roundSafety(verdict.safety) || verdict.safety;

    if (verdict.safety < 1) return 'Too weak: ' + strength.name + ' ' + breaks + ' at ' + formatNumber(share * 100, 2) + '% of this load.';

    if (failed.includes('buckling')) return 'It would suddenly buckle at ' + saySafety(buckling!) + ' times this load.';

    if (failed.includes('strength')) return 'It holds, but with less reserve than the ' + saySafety(requiredSafety) + '× you asked for.';

    if (failed.includes('deflection'))
        return 'Strong enough, but it bends ' + show('length', verdict.deflectionMm, units) + ' where ' + show('length', maxDeflectionMm!, units) + ' is allowed.';

    // The limit counts from the load as set, the sentence from the one that is shown.
    const left = verdict.limit / times;

    if (left > 100) return 'It barely notices this load.';

    return 'It takes ' + saySafety(left) + ' times this load before it ' + (left < verdict.safety ? 'buckles.' : breaks + '.');
}

/** Judges a test with every load multiplied, in words. */
export function readStress(test: Tested, times = 1, units: StressUnits = 'newtons'): StressJudgement {

    const verdict = judgeStress(test, test.figures, times);

    return { ...verdict, outcome: !verdict.passed ? 'fail' : verdict.rough ? 'rough' : 'pass', sentence: say(test, verdict, units, times) };
}

/** What everything that pushes adds up to at a multiple of the loads. A part that only carries itself has no such number. */
export function showApplied({ applied }: StressFigures, times: number, units: StressUnits) {

    if (!Number.isFinite(times)) return 'No limit';

    return applied ? show(quantityOf(applied.unit), applied.value * times, units) : formatNumber(times) + '× its weight';
}
