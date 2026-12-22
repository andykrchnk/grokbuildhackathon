import type { StressField, StressRun } from '@repo/types';
import type { PreparedPart } from '@/entities/assembly';
import { fitsBox } from '@/entities/stress';

/**
 * The answer to draw on a part. A part that has changed since its test shows its real surface
 * instead: colours of the old shape would stand in the wrong place, and new marks on them too.
 */
export function pictureOf(run: StressRun | null, { id, geometry }: PreparedPart): StressField | null {

    if (!run || run.report.partId !== id || run.report.stale) return null;

    if (!geometry.boundingBox) geometry.computeBoundingBox();

    return fitsBox(run.field, geometry.boundingBox!) ? run.field : null;
}
