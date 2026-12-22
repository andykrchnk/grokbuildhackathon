import { SPLIT } from './element.ts';

import type { Grid } from './grid.ts';
import type { Surface } from './surface.ts';

/** Where straight lines along one axis enter and leave the part, per line. */
export interface Crossings {
    starts: Uint32Array;
    at: Float64Array;
    /** 1 going in, -1 coming out. */
    turns: Int8Array;
    /** Triangle that the line passes through there. */
    walls: Uint32Array;
    broken: number;
}

/** Axis `w` of the lines, and the two axes across them. */
export function crossings(surface: Surface, origin: Grid['origin'], step: Grid['size'], counts: Grid['counts'], w: number): Crossings {

    const { points, triangles, flats } = surface;

    const u = (w + 1) % 3,
        v = (w + 2) % 3;

    const wide = counts[u] * SPLIT,
        deep = counts[v] * SPLIT;

    const starts = new Uint32Array(wide * deep + 1);

    let at = new Float64Array(0),
        turns = new Int8Array(0),
        walls = new Uint32Array(0);

    // Lines are moved off the round numbers that drawings use, so they miss edges and corners.
    const uFrom = origin[u] + step[u] * 0.50013,
        vFrom = origin[v] + step[v] * 0.49989;

    // Both triangles at an edge get the very same number, so a line passes through exactly one of them.
    const side = (a: number, b: number, pu: number, pv: number) => {

        const isSwapped = points[a + u] > points[b + u] || (points[a + u] === points[b + u] && points[a + v] > points[b + v]);

        const [p, q] = isSwapped ? [b, a] : [a, b];

        const value = (points[q + u] - points[p + u]) * (pv - points[p + v]) - (points[q + v] - points[p + v]) * (pu - points[p + u]);

        return value > 0 !== isSwapped;
    };

    for (let pass = 0; pass < 2; pass++) {

        const next = starts.slice();

        for (let t = 0; t < triangles.length; t += 3) {

            const facing = flats[t + w];

            if (Math.abs(facing) < 1e-9) continue;

            let a = triangles[t] * 3,
                b = triangles[t + 1] * 3;

            const c = triangles[t + 2] * 3;

            if (facing < 0) [a, b] = [b, a];

            const uLow = Math.max(0, Math.ceil((Math.min(points[a + u], points[b + u], points[c + u]) - uFrom) / step[u])),
                uHigh = Math.min(wide - 1, Math.floor((Math.max(points[a + u], points[b + u], points[c + u]) - uFrom) / step[u])),
                vLow = Math.max(0, Math.ceil((Math.min(points[a + v], points[b + v], points[c + v]) - vFrom) / step[v])),
                vHigh = Math.min(deep - 1, Math.floor((Math.max(points[a + v], points[b + v], points[c + v]) - vFrom) / step[v]));

            for (let j = vLow; j <= vHigh; j++) {

                const pv = vFrom + j * step[v];

                for (let i = uLow; i <= uHigh; i++) {

                    const pu = uFrom + i * step[u];

                    if (!side(a, b, pu, pv) || !side(b, c, pu, pv) || !side(c, a, pu, pv)) continue;

                    const line = j * wide + i;

                    if (!pass) starts[line + 1]++;
                    else {

                        at[next[line]] = points[a + w] - (flats[t + u] * (pu - points[a + u]) + flats[t + v] * (pv - points[a + v])) / facing;
                        walls[next[line]] = t / 3;
                        turns[next[line]++] = facing < 0 ? 1 : -1;
                    }
                }
            }
        }

        if (!pass) {

            for (let i = 1; i < starts.length; i++) starts[i] += starts[i - 1];
            at = new Float64Array(starts[starts.length - 1]);
            turns = new Int8Array(at.length);
            walls = new Uint32Array(at.length);
        }
    }

    let broken = 0;

    for (let line = 0; line + 1 < starts.length; line++) {

        const from = starts[line],
            to = starts[line + 1];

        for (let i = from; i < to; i++) {

            for (let k = i; k > from && (at[k - 1] > at[k] || (at[k - 1] === at[k] && turns[k - 1] < turns[k])); k--) {

                [at[k - 1], at[k]] = [at[k], at[k - 1]];
                [turns[k - 1], turns[k]] = [turns[k], turns[k - 1]];
                [walls[k - 1], walls[k]] = [walls[k], walls[k - 1]];
            }
        }

        let depth = 0,
            isOdd = false;

        for (let i = from; i < to; i++) {

            depth += turns[i];

            // A line that comes out before it went in passed a hole, or a body that is inside out.
            if (depth < 0 && i + 1 < to && at[i + 1] - at[i] > step[w] * 1e-3) isOdd = true;
        }

        if (depth || isOdd) broken++;
    }

    return { starts, at, turns, walls, broken };
}

/** Calls back with every stretch of material along a line, and with the crossings where it starts and ends. */
export function eachStretch(
    { starts, at, turns }: Pick<Crossings, 'starts' | 'at' | 'turns'>,
    line: number,
    visit: (from: number, to: number, enter: number, leave: number) => void,
) {

    let depth = 0,
        entered = 0;

    for (let i = starts[line]; i < starts[line + 1]; i++) {

        if (!depth && turns[i] > 0) entered = i;

        const isInside = depth > 0;

        depth = Math.max(0, depth + turns[i]);

        if (isInside && !depth && at[i] > at[entered]) visit(at[entered], at[i], entered, i);
    }
}
