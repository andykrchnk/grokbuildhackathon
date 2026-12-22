import { nodalStrain } from './element.ts';
import { eigen } from './surface.ts';
import { apply as stiff, guide, type Level, product, refineAnswer, type System } from './system.ts';
import { type Wall, wallOf } from './thin.ts';

import type { Field } from './recover.ts';

const STEPS = 60;

/** Buckling at this many times the load is not worth looking for. */
const FAR = 200;

/** A part that gives way at less than a fifth of the load that snaps it does not need that load to the last digit. */
const NEAR = 5;

/** A search that is still this many times too far off, or that hardly moves any more, will not get near what is worth finding. */
const HOPELESS = { times: 10, moving: 0.02 };

/** Walls that may bend this many times as easily as calculated ring too low for their frequency to be shown. */
const SOFT = 1.25;

/** Two grids tell what smaller cells would find, unless the larger cells make the part this many times as stiff. Then they are too large to go by. */
const APART = 2.5;

/** Below this share of the finest grid's answer, what both grids point to is only about right. */
const ROUGH = 0.8;

/** How much an answer may still move in one step before it counts as found: from nothing, and from a shape that is close already. */
const SETTLED = 2e-4,
    FINISHED = 2e-3;

/**
 * Largest values of xᵀBx / xᵀKx, all of them at once. Every step asks the coarse grids once per shape for
 * a better direction and picks the best mix of old and new, so the equations never have to be solved.
 * The search gives up early when nothing near `worth` shows up. Shapes found on a coarser grid give it a good start.
 * It carries two shapes more than wanted and returns them too. Their values are only about right.
 */
export function strongest(
    system: System,
    at: number,
    apply: (v: Float64Array, out: Float64Array) => void,
    wanted: number,
    { worth = -Infinity, start }: { worth?: number; start?: Float64Array[] } = {},
) {

    const level = system.levels[at];

    const size = level.nodes.length * 3,
        width = Math.min(wanted + 2, size);

    // A shape together with K and B times it.
    const triple = (x: Float64Array) => {

        const k = new Float64Array(size),
            b = new Float64Array(size);

        stiff(level, x, k);
        apply(x, b);

        return { x, k, b };
    };

    type Triple = ReturnType<typeof triple>;

    // Any start that no symmetry of the part can cancel will do.
    let shapes: Triple[] = Array.from({ length: width }, (_, j) => {

        if (start?.[j]) return triple(start[j]);

        const pushed = new Float64Array(size);

        apply(
            Float64Array.from({ length: size }, (_, i) => (((i + 1) * (0.6180339887 + 0.1234567 * j)) % 1) - 0.4),
            pushed,
        );

        return triple(guide(system, at, pushed));
    });

    let ways: Triple[] = [],
        values: number[] = [],
        found: number[] = [],
        calm = 0;

    for (let step = 0; step < STEPS; step++) {

        const all = [...shapes, ...ways];

        const mix = blend(all, width);

        if (!mix.values.length) return { values: [], shapes: [], isSettled: true };

        const join = (from: number, j: number, part: 'x' | 'k' | 'b') => {

            const out = new Float64Array(size);

            for (let s = from; s < all.length; s++) {

                const weight = mix.weights[j][s],
                    list = all[s][part];

                if (weight) for (let i = 0; i < size; i++) out[i] += weight * list[i];
            }

            return out;
        };

        const next = mix.values.map((_, j): Triple => ({ x: join(0, j, 'x'), k: join(0, j, 'k'), b: join(0, j, 'b') }));

        const last = ways.length ? mix.values.map((_, j): Triple => ({ x: join(shapes.length, j, 'x'), k: join(shapes.length, j, 'k'), b: join(shapes.length, j, 'b') })) : [];

        values = mix.values.filter((value) => value > 0);

        const best = mix.values.slice(0, wanted);

        const [before = 0] = found;

        calm = best.length === found.length && best.every((value, i) => Math.abs(value - found[i]) <= (start ? FINISHED : SETTLED) * Math.abs(best[0])) ? calm + 1 : 0;
        found = best;

        if (calm > 1) return { values, shapes: next.map(({ x }) => x), isSettled: true };

        if (step > 8 && best[0] < worth && (best[0] < worth / HOPELESS.times || best[0] - before < HOPELESS.moving * best[0])) return { values: [], shapes: [], isSettled: true };

        shapes = next;

        const better = next.map(({ k, b }, j) => {

            const left = new Float64Array(size);

            for (let i = 0; i < size; i++) left[i] = b[i] - mix.values[j] * k[i];

            return triple(guide(system, at, left));
        });

        ways = [...better, ...last];
    }

    return { values, shapes: shapes.map(({ x }) => x), isSettled: false };
}

/** The mixes of some shapes with the largest values, and shapes that say nothing new left out. */
function blend(all: { x: Float64Array; k: Float64Array; b: Float64Array }[], wanted: number) {

    const n = all.length;

    const table = (part: 'k' | 'b', scale: number[]) => {

        const out = new Float64Array(n * n);

        for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) out[i * n + j] = out[j * n + i] = product(all[i].x, all[j][part]) * scale[i] * scale[j];

        return out;
    };

    const scale = all.map(({ x, k }) => 1 / Math.sqrt(Math.max(product(x, k), 1e-300)));

    const { values, vectors } = eigen(table('k', scale), n);

    const kept = values.map((_, i) => i).filter((i) => values[i] > 1e-9);

    const m = kept.length;

    // Columns that turn the shapes into ones square to each other.
    const base = kept.map((i) => Float64Array.from({ length: n }, (_, s) => vectors[s * n + i] / Math.sqrt(values[i])));

    const b = table('b', scale);

    const small = new Float64Array(m * m);

    const image = base.map((column) => Float64Array.from({ length: n }, (_, i) => column.reduce((sum, value, j) => sum + b[i * n + j] * value, 0)));

    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) small[i * m + j] = product(base[i], image[j]);

    const mixed = eigen(small, m);

    const order = mixed.values
        .map((_, i) => i)
        .sort((i, j) => mixed.values[j] - mixed.values[i])
        .slice(0, wanted);

    return {
        values: order.map((i) => mixed.values[i]),
        weights: order.map((i) => Float64Array.from({ length: n }, (_, s) => scale[s] * base.reduce((sum, column, j) => sum + column[s] * mixed.vectors[j * m + i], 0))),
    };
}

/** What a stiffness comes to with ever smaller cells. Those of the coarse grid are twice as large, and so about four times as far off. */
const settle = (fine: number, coarse = fine) => (coarse > fine && coarse < APART * fine ? fine - (coarse - fine) / 3 : fine);

/** Mass of every node in tonnes, for a density in t/mm³. */
export function weigh(level: Level, density: number) {

    const mass = new Float64Array(level.nodes.length);

    for (let c = 0; c < level.grid.cells.length; c++) {

        const { share } = level.matrices[level.matrixOf[c]];

        for (let n = 0; n < 8; n++) mass[level.corners[c * 8 + n]] += share[n] * density;
    }

    return mass;
}

/**
 * Lowest frequencies in hertz of a part with the given modulus, or none when they cannot be told.
 * They are looked for on the second grid if there is one, and finished on the finest. Slanted walls hardly
 * thicker than a cell come out too stiff on both, and the difference tells by how much.
 */
export function ring(system: System, modulus: number, density: number, wanted: number) {

    const search = (at: number, start?: Float64Array[]) => {

        const mass = weigh(system.levels[at], density);

        return strongest(
            system,
            at,
            (v, out) => {

                for (let i = 0; i < mass.length; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = mass[i] * v[i * 3 + k];
            },
            wanted,
            { ...(start && { start }) },
        );
    };

    const rough = system.levels.length > 1 ? search(1) : undefined;

    if (rough && !rough.isSettled) return [];

    const { values, shapes, isSettled } = search(
        0,
        rough?.shapes.map((shape) => refineAnswer(system, 1, shape)),
    );

    if (!isSettled) return [];

    const hertz = values.map((value, i) => Math.sqrt(settle(modulus / value, rough && modulus / rough.values[i])) / (2 * Math.PI)),
        unknown = values.findIndex((value, i) => rough && value > APART * rough.values[i]),
        walls = shapes.map((shape) => wallOf(system.levels[0], shape));

    // A thin wall may really ring lower than calculated. Whatever lies above that might not be the lowest.
    const least = Math.min(...hertz.map((value, i) => (walls[i] && walls[i].softer > SOFT ? value / Math.sqrt(walls[i].softer) : Infinity)));

    return hertz.slice(0, unknown < 0 ? wanted : Math.min(wanted, unknown)).filter((value) => value < least);
}

interface Snap {
    isSettled: boolean;
    factor?: number;
    /** A wall that is too thin for the cells and may really fold before the part does, or before it breaks. */
    wall?: Wall;
    /** The two grids are so far apart that the part may snap a little sooner still. */
    isRough?: boolean;
}

/**
 * How many times the load the part takes before it snaps sideways, or no factor when it never does.
 * A search that ran out of steps can only have found too high a factor. The fields are those of the finest
 * grid and, if there is one, the next: its larger cells find the shape quickly but make thin walls too stiff,
 * so the finest grid has a say where it counts, near the `safety` of the part. It makes them a little too stiff
 * as well, and the difference tells by how much.
 */
export function buckle(system: System, [fine, coarse]: [Field, Field?], modulus: number, safety: number): Snap {

    const search = (at: number, field: Field, start?: Float64Array[]) => {

        const { values, shapes, isSettled } = strongest(system, at, loosen(system.levels[at], field), 1, { worth: modulus / FAR, ...(start && { start }) });

        const found = values.map((value, i) => {

            const shape = at ? refineAnswer(system, at, shapes[i]) : shapes[i];

            const factor = modulus / value,
                wall = wallOf(system.levels[0], shape);

            return { shape, factor, wall, least: factor / (wall?.softer ?? 1) };
        });

        return { found, isSettled };
    };

    const rough = coarse && search(1, coarse);

    const isEnough = rough && (!rough.isSettled || rough.found.every(({ least }) => least > safety * NEAR));

    const { found, isSettled } = isEnough
        ? rough
        : search(
              0,
              fine,
              rough?.found.map(({ shape }) => shape),
          );

    const [first] = found;

    // The search does not care for values that are too far off to matter, so they come out by chance.
    if (!first || first.factor > FAR) return { isSettled };

    // A thick post that folds first in the calculation must not hide a thin wall that really folds before it.
    const wall = found.find(({ least }) => least < Math.min(safety, first.factor))?.wall;

    const coarser = rough?.found[0]?.factor ?? 0;

    const factor = settle(first.factor, coarser);

    return { isSettled, factor, ...(wall && { wall }), isRough: factor < safety && (factor < ROUGH * first.factor || coarser > APART * first.factor) };
}

/** What the stress takes away from the stiffness of a part, as a map from how it moves to the forces that go with it. */
function loosen({ grid, corners }: Level, field: Field) {

    const { origin, size, counts, cells } = grid;

    // 8 × 8 numbers per cell, alike in all three directions.
    const added = new Float64Array(cells.length * 64);

    const b = new Float64Array(6 * 24),
        slope = new Float64Array(24),
        flow = new Float64Array(3);

    for (let c = 0; c < cells.length; c++) {

        const place = cells[c];

        const cell = [place % counts[0], Math.floor(place / counts[0]) % counts[1], Math.floor(place / (counts[0] * counts[1]))];

        for (let q = c * 8; q < c * 8 + 8; q++) {

            const volume = field.volume[q];

            if (!volume) continue;

            const [x, y, z] = [0, 1, 2].map((k) => 2 * ((field.at[q * 3 + k] - origin[k]) / size[k] - cell[k]) - 1);

            nodalStrain(size, x, y, z, b);

            for (let n = 0; n < 8; n++) for (let k = 0; k < 3; k++) slope[n * 3 + k] = b[k * 24 + n * 3 + k];

            const s = field.stress.subarray(q * 6, q * 6 + 6);

            for (let m = 0; m < 8; m++) {

                const [gx, gy, gz] = [slope[m * 3], slope[m * 3 + 1], slope[m * 3 + 2]];

                flow[0] = s[0] * gx + s[3] * gy + s[5] * gz;
                flow[1] = s[3] * gx + s[1] * gy + s[4] * gz;
                flow[2] = s[5] * gx + s[4] * gy + s[2] * gz;

                for (let n = 0; n < 8; n++) added[c * 64 + n * 8 + m] -= volume * (slope[n * 3] * flow[0] + slope[n * 3 + 1] * flow[1] + slope[n * 3 + 2] * flow[2]);
            }
        }
    }

    return (v: Float64Array, out: Float64Array) => {

        for (let c = 0; c < cells.length; c++) {

            for (let n = 0; n < 8; n++) {

                const to = corners[c * 8 + n] * 3;

                for (let m = 0; m < 8; m++) {

                    const from = corners[c * 8 + m] * 3,
                        weight = added[c * 64 + n * 8 + m];

                    out[to] += weight * v[from];
                    out[to + 1] += weight * v[from + 1];
                    out[to + 2] += weight * v[from + 2];
                }
            }
        }
    };
}
