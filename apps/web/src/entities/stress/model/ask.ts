import type { StressReport } from '@repo/types';

import { formatNumber, show, type StressUnits } from './units.ts';
import { readStress, saySafety, showApplied } from './verdict.ts';

/** A message for the agent about a test: to explain it, or to make the part strong enough when it failed. */
export function askAbout(report: StressReport, partName: string, units: StressUnits) {

    const { figures, name, requiredSafety, maxDeflectionMm } = report;

    const { outcome, limit } = readStress(report, 1, units);

    const load = figures.applied ? 'With ' + showApplied(figures, 1, units) : 'Under its own weight';

    // The number that counts is the limit that comes first.
    const buckles = limit < figures.safety;

    const facts = [
        load + ' the safety factor' + (buckles ? ' against buckling' : '') + ' is ' + saySafety(limit) + ' and at least ' + formatNumber(requiredSafety) + ' is required.',
        'The highest stress is ' +
            show('stress', figures.peakMPa, units) +
            ' where ' +
            figures.strength.name +
            ' takes ' +
            show('stress', figures.strength.limitMPa, units) +
            ' (' +
            figures.peakOn +
            ').',
        'It moves by ' + show('length', figures.deflectionMm, units) + (maxDeflectionMm ? ' and at most ' + show('length', maxDeflectionMm, units) + ' is allowed.' : '.'),
    ].join(' ');

    if (outcome === 'fail')
        return (
            'Make the part ' + partName + ' strong enough for its stress test “' + name + '”. ' + facts + ' Keep the way it joins the other parts, then run the stress test again.'
        );

    return 'Explain the stress test “' + name + '” of the part ' + partName + ' in plain words. ' + facts + ' Is that enough, and what would you change?';
}
