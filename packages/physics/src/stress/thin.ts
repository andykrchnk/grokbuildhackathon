import { PIECES, SPLIT } from './element.ts';
import { columns, type Stretches } from './gaps.ts';
import { bodies, type Grid } from './grid.ts';

import type { Field } from './recover.ts';
import type { Surface } from './surface.ts';
import type { Level } from './system.ts';

/** A cell of a wall that is too thin for the cells. */
export interface Wall {
    /** Thickness as a share of a cell. */
    share: number;
    /** About how many times as easily as calculated the wall may really bend. */
    softer: number;
    /** The wall is slanted and only cuts a corner of this cell. */
    isCorner?: boolean;
    /** It grows out of something thicker here. */
    isFoot?: boolean;
}

/** Walls count as too thin for the cells when they fill less than this share of one. */
export const THIN = 0.9;

/** A cell with this many times more material than its wall needs holds a piece of something thicker too. */
const MIXED = 1.5;

/** A wall that runs beside a cell never fills it up to here. */
const WHOLE = 0.95;

/** A shape that takes this share of its bending in thin walls depends on how well they are calculated. */
const THINNESS = 0.25;

/** How much further than the rest of the part a thin wall may move before the deflection is about that wall. */
const FURTHER = 1.25;

/** A place among the cells and all that touch it, as far as the box goes. */
function around(counts: Grid['counts'], place: number) {

    const at = [place % counts[0], Math.floor(place / counts[0]) % counts[1], Math.floor(place / (counts[0] * counts[1]))];

    const near = (k: number) => [at[k] - 1, at[k], at[k] + 1].filter((i) => i >= 0 && i < counts[k]);

    return near(2).flatMap((z) => near(1).flatMap((y) => near(0).map((x) => x + counts[0] * (y + counts[1] * z))));
}

/**
 * How many times as easily as its cells a wall may bend. The cells know their material to a quarter of an edge.
 * Along the grid that spreads a wall over one or two quarters, and a slanted one over whole cells.
 */
const soften = (share: number, isSlanted: boolean) => (isSlanted ? 1 / share ** 2 : 1 + 2 / (SPLIT * share) ** 2);

/** The cells of all walls that are too thin for them, by place. */
export function findWalls({ flats }: Surface, axes: Stretches[], { size, counts, index, fill }: Grid) {

    const found = new Map<number, Wall>();

    axes.forEach(({ starts, from, to, enter, leave }, w) => {

        const { place, stride } = columns(counts, w);

        const seen = new Map<number, { lines: number; sum: number; isSlanted: boolean }>();

        for (let line = 0; line + 1 < starts.length; line++) {

            for (let s = starts[line]; s < starts[line + 1]; s++) {

                if (to[s] - from[s] > 2 * THIN) continue;

                const [a, b] = [enter[s] * 3, leave[s] * 3];

                // Halfway between how both sides face. They are parallel in a wall, and not at an edge.
                const facing = [0, 1, 2].map((k) => (flats[b + k] - flats[a + k]) / 2);

                if (Math.hypot(...facing) < 0.97 || facing[w] < 0.55) continue;

                const share = ((to[s] - from[s]) * size[w] * facing[w]) / Math.hypot(...facing.map((n, k) => n * size[k]));

                if (share >= THIN) continue;

                const at = place(line) + Math.floor((from[s] + to[s]) / 2) * stride;

                const known = seen.get(at);

                if (known) {

                    known.lines++;
                    known.sum += share;
                } else seen.set(at, { lines: 1, sum: share, isSlanted: Math.max(...facing.map(Math.abs)) < 0.97 });
            }
        }

        for (const [at, { lines, sum, isSlanted }] of seen) {

            const share = sum / lines;

            if (lines >= SPLIT ** 2 / 4 && share < (found.get(at)?.share ?? Infinity)) found.set(at, { share, softer: soften(share, isSlanted) });
        }
    });

    // A wall goes on in two directions. A thin edge or tip has few thin cells around it.
    const walls = new Map([...found].filter(([at]) => around(counts, at).filter((near) => found.has(near)).length > 5));

    const isFuller = (place: number, most: number) => {

        let sum = 0;

        for (let i = index[place] * PIECES; i < (index[place] + 1) * PIECES; i++) sum += fill[i];

        return sum > most * PIECES * 255;
    };

    const all = new Map(walls);

    for (const [place, wall] of walls)
        for (const near of around(counts, place))
            if (index[near] >= 0 && !all.has(near) && !isFuller(near, Math.min(MIXED * wall.share, WHOLE))) all.set(near, { ...wall, isCorner: true });

    for (const [place, wall] of walls) wall.isFoot = isFuller(place, MIXED * wall.share) || around(counts, place).some((near) => index[near] >= 0 && !all.has(near));

    return all;
}

/** Twice the energy in one cell of a shape. */
function createEnergy({ corners, matrices, matrixOf }: Level, shape: Float64Array) {

    const own = new Float64Array(24);

    return (c: number) => {

        const { stiffness } = matrices[matrixOf[c]];

        for (let n = 0; n < 8; n++) for (let k = 0; k < 3; k++) own[n * 3 + k] = shape[corners[c * 8 + n] * 3 + k];

        let sum = 0;

        for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) sum += own[i] * stiffness[i * 24 + j] * own[j];

        return sum;
    };
}

/** The usual wall among those that a shape bends, or nothing when it bends mostly something thicker. */
export function wallOf(level: Level, shape: Float64Array): Wall | undefined {

    const { index, cells, thin } = level.grid;

    if (!thin?.size) return undefined;

    const energyIn = createEnergy(level, shape);

    let all = 0,
        inside = 0,
        share = 0,
        softer = 0;

    for (let c = 0; c < cells.length; c++) all += energyIn(c);

    for (const [place, wall] of thin) {

        if (index[place] < 0) continue;

        const energy = energyIn(index[place]);

        inside += energy;
        share += energy * wall.share;
        softer += energy * wall.softer;
    }

    return inside > THINNESS * all ? { share: share / inside, softer: softer / inside } : undefined;
}

/**
 * About how much bending pulls at the skin of the thin walls, by place. The cells see the middle of such a wall,
 * where bending leaves no stress at all. It still takes energy, and that tells how hard the skin is pulled.
 */
export function strainWalls(level: Level, { stress, volume }: Field, u: Float64Array, poisson: number) {

    const { index, counts, size, thin } = level.grid;

    const energyIn = createEnergy(level, u);

    const known = new Map<number, { bent: number; volume: number }>();

    for (const [place, { share }] of thin ?? []) {

        const c = index[place];

        if (c < 0) continue;

        let pulled = 0,
            total = 0;

        for (let q = c * 8; q < (c + 1) * 8; q++) {

            const [xx, yy, zz, xy, yz, zx] = stress.subarray(q * 6, q * 6 + 6);

            total += volume[q];
            pulled += volume[q] * (xx ** 2 + yy ** 2 + zz ** 2 - 2 * poisson * (xx * yy + yy * zz + zz * xx) + 2 * (1 + poisson) * (xy ** 2 + yz ** 2 + zx ** 2));
        }

        if (total > MIXED * share * size[0] * size[1] * size[2]) continue;

        known.set(place, { bent: Math.max(0, energyIn(c) - pulled), volume: total });
    }

    const found = new Map<number, number>();

    for (const [place, { softer, isCorner }] of thin ?? []) {

        if (isCorner || !known.has(place)) continue;

        let bent = 0,
            total = 0;

        for (const near of around(counts, place)) {

            const beside = known.get(near);

            bent += beside?.bent ?? 0;
            total += beside?.volume ?? 0;
        }

        if (total) found.set(place, Math.sqrt((3 * bent * softer) / total));
    }

    return found;
}

/** Whether what moves furthest is a thin wall or hangs on one, and not the part that carries it. The part is held at the `held` points. */
export function isWallFurthest(grid: Grid, held: Float64Array[], points: Float64Array, move: Float64Array) {

    const { index, counts, cells, origin, size, thin } = grid;

    if (!thin?.size) return false;

    const placeOf = (list: Float64Array, at: number) => {

        const [x, y, z] = [0, 1, 2].map((k) => Math.min(counts[k] - 1, Math.max(0, Math.floor((list[at + k] - origin[k]) / size[k]))));

        return x + counts[0] * (y + counts[1] * z);
    };

    // Without its thin walls the part falls into pieces. One that no hold touches hangs on such a wall.
    const thick = cells.filter((place) => !thin.has(place));

    const own = new Int32Array(index.length).fill(-1);

    thick.forEach((place, c) => (own[place] = c));

    const { group } = bodies({ ...grid, cells: thick, index: own });

    const places = new Set(held.flatMap((list) => Array.from({ length: list.length / 3 }, (_, i) => placeOf(list, i * 3))));

    const steady = new Set([...places].flatMap((place) => around(counts, place).filter((near) => own[near] >= 0)).map((near) => group[own[near]]));

    let wall = 0,
        rest = 0;

    for (let v = 0; v < points.length; v += 3) {

        const place = placeOf(points, v);

        const length = Math.hypot(move[v], move[v + 1], move[v + 2]);

        if (thin.has(place) || (own[place] >= 0 && !steady.has(group[own[place]]))) wall = Math.max(wall, length);
        // The rim of a thin wall may lie just outside its cells.
        else if (index[place] >= 0) rest = Math.max(rest, length);
    }

    return wall > FURTHER * rest;
}
