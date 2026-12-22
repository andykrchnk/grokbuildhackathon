import { PLENTY } from '@repo/types';

/** Share of the meter for everything below 1, where the part gives way. */
const WEAK = 0.25;

/** Where a safety factor stands on the meter, from 0 to 1. Above 1 every power of ten takes the same room, up to 100. */
export const meterAt = (safety: number) => (safety <= 1 ? Math.max(0, safety) * WEAK : Math.min(1, WEAK + ((1 - WEAK) * Math.log10(safety)) / 2));

/** Where the load as set stands on the load slider. */
const SET = 1 / 3;

const STEPS = 160;

/** The closest two stops of the slider can be, as a share of it. A real limit catches the thumb around it. */
const CATCH = 0.014;

export interface LoadStop {
    /** From 0 to 1 along the slider. */
    at: number;
    /** Multiple of the set loads. */
    times: number;
}

export interface LoadScale {
    stops: LoadStop[];
    end: number;
    /** Where the reserve starts to shrink below what was asked for, and where the part gives way. */
    reachAt: number;
    limitAt: number;
}

/**
 * The load slider. The first third runs from nothing to the load as set. The rest grows by the same
 * factor per step, so it reaches a little beyond the point of failure for a part that takes twice
 * its load as well as for one that takes hundreds of times as much.
 */
export function loadScale({ reach, limit }: { reach: number; limit: number }): LoadScale {

    const end = Math.min(PLENTY, Math.max(3, Number((Number.isFinite(limit) ? limit * 1.3 : 0).toPrecision(2))));

    const place = (times: number) => Math.min(1, times <= 1 ? times * SET : SET + ((1 - SET) * Math.log(times)) / Math.log(end));

    // A hair below, so that a load right at a limit still counts as within it.
    const marks = [1, reach * (1 - 1e-9), limit * (1 - 1e-9)].filter((times) => times > 0 && times < end).map((times) => ({ at: place(times), times }));

    const stops: LoadStop[] = [...marks];

    for (let i = 0; i <= STEPS; i++) {

        const at = i / STEPS;

        const raw = at <= SET ? at / SET : end ** ((at - SET) / (1 - SET));

        const times = i === STEPS ? end : Number(raw.toPrecision(3));

        const isEnd = i === 0 || i === STEPS;

        if (isEnd || !marks.some((mark) => Math.abs(mark.at - at) < CATCH)) stops.push({ at: place(times), times });
    }

    const sorted = stops.sort((a, b) => a.at - b.at).filter((stop, i, all) => !i || stop.at - all[i - 1].at > 1e-6);

    return { stops: sorted, end, reachAt: place(reach), limitAt: place(limit) };
}

/** The stop closest to a multiple of the loads. */
export function stopFor({ stops }: LoadScale, times: number) {

    return stops.reduce((best, stop) => (Math.abs(stop.times - times) < Math.abs(best.times - times) ? stop : best));
}

/** Round numbers from 0 up to the end of a scale, at most five. */
export function ticksTo(top: number) {

    if (!(top > 0) || !Number.isFinite(top)) return [0];

    const power = 10 ** Math.floor(Math.log10(top / 2));

    const step = [1, 2, 2.5, 5, 10].map((by) => by * power).find((by) => top / by <= 4)!;

    return Array.from({ length: Math.floor(top / step + 1e-9) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}
