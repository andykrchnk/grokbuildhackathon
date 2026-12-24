// The clockwork of the machines on the sign-in screen. Everything here is a plain function of
// the time, so a paused, repeated or slow scene always shows the same picture for a moment.

export function clamp(value: number, min = 0, max = 1) {

    return Math.min(max, Math.max(min, value));
}

/** How far a stretch of time has come, from 0 to 1. */
export function part(time: number, start: number, duration: number) {

    return clamp((time - start) / duration);
}

/** Leaves fast and settles slowly, as a part that finds its seat. */
export function settle(x: number) {

    return x >= 1 ? 1 : 1 - 2 ** (-10 * x) * (1 - x);
}

/** Starts and stops gently. */
export function glide(x: number) {

    return x * x * x * (x * (x * 6 - 15) + 10);
}

/** A value at certain moments, with a gentle start and stop at each of them. */
export type Keys = readonly (readonly [time: number, value: number])[];

export function at(keys: Keys, time: number) {

    const next = keys.findIndex(([moment]) => moment > time);

    if (next === 0) return keys[0][1];

    if (next === -1) return keys[keys.length - 1][1];

    const [start, from] = keys[next - 1];

    const [end, to] = keys[next];

    return from + (to - from) * glide((time - start) / (end - start));
}

export interface Swing {
    /** Along the arm, outwards. */
    out: Float32Array;
    /** Across the arm, against the turn. */
    back: Float32Array;
}

/** Steps a second at which a swing is worked out. */
export const SWING_RATE = 120;

/**
 * How a load on a rope swings while the arm that carries it turns: a pendulum whose top is
 * dragged along. `turn` gives the angle of the arm, `reach` is its length in lengths of the rope.
 */
export function swingOf(turn: (time: number) => number, duration: number, { period, damping, reach }: { period: number; damping: number; reach: number }): Swing {

    const count = Math.ceil(duration * SWING_RATE) + 1;

    const step = 1 / SWING_RATE;

    const stiffness = ((2 * Math.PI) / period) ** 2;

    const out = new Float32Array(count);

    const back = new Float32Array(count);

    let [a, da, b, db] = [0, 0, 0, 0];

    for (let i = 1; i < count; i++) {

        const time = i * step;

        const before = turn(time - step),
            now = turn(time),
            after = turn(time + step);

        const speed = (after - before) / (2 * step);

        const gain = (after - 2 * now + before) / step ** 2;

        da += (reach * speed ** 2 - stiffness * a - damping * da) * step;
        db += (reach * gain - stiffness * b - damping * db) * step;
        a += da * step;
        b += db * step;
        out[i] = a;
        back[i] = b;
    }

    return { out, back };
}

/** Seconds in which a request is typed, before its machine comes. */
export const TYPING = 1.9;

/** The letters of a request that are typed by now. */
export function typed(text: string, time: number, duration: number) {

    return text.slice(0, Math.round(text.length * part(time, 0, duration)));
}
