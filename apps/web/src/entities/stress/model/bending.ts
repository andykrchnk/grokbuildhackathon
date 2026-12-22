import type { StressField } from '@repo/types';

import { pickExaggeration } from './shape.ts';

/** The farthest that a drawn part may bend, as a share of its size. Beyond it nobody recognises the part. */
const LIMIT = 0.3;

/**
 * How many times larger than calculated the bending is drawn at a multiple of the set loads.
 * It is one number until the picture would fall apart, and never smaller than the truth.
 */
export function exaggerationAt({ reachMm, span }: Pick<StressField, 'reachMm' | 'span'>, times = 1) {

    const wanted = pickExaggeration(reachMm, span);

    const bent = reachMm * times;

    return bent > 0 ? Math.max(1, Math.min(wanted, (LIMIT * Math.hypot(span.x, span.y, span.z)) / bent)) : wanted;
}
