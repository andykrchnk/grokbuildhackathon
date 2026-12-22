import { PIECES, SPLIT } from './element.ts';
import { findGaps, findThin, type Gaps, listStretches } from './gaps.ts';
import { firstOf, link, separate } from './groups.ts';
import { crossings, eachStretch } from './lines.ts';

import type { Surface } from './surface.ts';

/** A part in small bricks. Cells at its skin know how much of each sub-cell is material. */
export interface Grid {
    origin: readonly [number, number, number];
    size: readonly [number, number, number];
    /** Cells along each axis. */
    counts: readonly [number, number, number];
    /** Place in the box of every cell with material. */
    cells: Uint32Array;
    /** Number of the cell at a place, or -1. */
    index: Int32Array;
    /** How full each sub-cell is, from 0 to 255, in groups of 64. */
    fill: Uint8Array;
    /** Gaps too narrow for these cells, which join the material on both sides. */
    gaps?: Gaps;
    /** Places of cells in walls that are too thin for them, each with the thickness there as a share of a cell. */
    thin?: Map<number, number>;
    /** What hangs together, on a grid made by `coarsen`. Cells next to each other always do on the finest one. */
    joints?: Joints;
    /** How the cells of a finer grid went into these. */
    made?: Made;
}

/** The nodes that hold the cells together. */
interface Joints {
    /** Corner nodes of every cell, 8 per cell. */
    corners: Uint32Array;
    /** Place in the box of every node, in rising order. Nodes on both sides of a gap can share a place. */
    nodes: Uint32Array;
}

interface Made {
    /** Large cell that each small cell went into. */
    parents: Uint32Array;
    /** Half of the large cell that it takes up: 1 for the far one in x, 2 in y, 4 in z. */
    sides: Uint8Array;
    /** Directions in which the cells doubled. */
    doubled: readonly boolean[];
}

const FULL = 255;

/** Walls that fill less than this share of a cell come out too stiff. */
export const THIN = 0.9;

/** A number of cells that halves evenly a few times, so that the coarse grids fit the part as well as the fine one. */
function even(count: number) {

    if (count < 1.4) return 1;

    if (count < 2.8) return 2;

    return count < 5.6 ? 4 : Math.max(8, Math.round(count / 8) * 8);
}

/** Cuts a part into about `target` cells that fit its box exactly. */
export function createGrid(surface: Surface, target: number): Grid {

    const first = fillGrid(surface, target);

    // A thin wall takes a whole cell however little of it is filled, so a large sheet would get far too many.
    const much = first.grid.cells.length / (target * 1.5);

    const { grid, lines } = much > 1.3 ? fillGrid(surface, target, Math.sqrt(much)) : first;

    const stretches = listStretches(lines, grid);

    return { ...grid, gaps: findGaps(surface, stretches, grid, joinAll(grid).nodes), thin: findThin(surface, stretches, grid, THIN) };
}

function fillGrid(surface: Surface, target: number, wider = 1) {

    const extent = [0, 1, 2].map((k) => surface.high[k] - surface.low[k]);

    let edge = wider * Math.cbrt(surface.volume / target);

    // An open frame has a huge box around little material.
    edge = Math.max(edge, Math.cbrt((extent[0] * extent[1] * extent[2]) / 6e6));

    const counts = extent.map((length) => even(length / edge)) as [number, number, number];

    const size = extent.map((length, k) => length / counts[k]) as [number, number, number];

    const origin = surface.low;

    const step = size.map((length) => length / SPLIT) as [number, number, number];

    const lines = [0, 1, 2].map((w) => crossings(surface, origin, step, counts, w));

    const checked = lines.reduce((sum, { starts }) => sum + starts.reduce((n, start, i) => n + (i && start > starts[i - 1] ? 1 : 0), 0), 0);

    if (lines.reduce((sum, { broken }) => sum + broken, 0) > checked * 0.02) throw new Error('The surface of this part is not closed, so its inside is not defined.');

    const index = new Int32Array(counts[0] * counts[1] * counts[2]).fill(-1);

    const stride = [1, counts[0], counts[0] * counts[1]];

    /** Every sub-cell along a line that has material, with its share. */
    const eachPiece = (w: number, visit: (cell: number, piece: number, share: number) => void) => {

        const u = (w + 1) % 3,
            v = (w + 2) % 3;

        const pieceStride = [1, SPLIT, SPLIT * SPLIT];

        const wide = counts[u] * SPLIT,
            deep = counts[v] * SPLIT,
            long = counts[w] * SPLIT;

        for (let j = 0; j < deep; j++) {

            for (let i = 0; i < wide; i++) {

                const cell = Math.floor(i / SPLIT) * stride[u] + Math.floor(j / SPLIT) * stride[v],
                    piece = (i % SPLIT) * pieceStride[u] + (j % SPLIT) * pieceStride[v];

                eachStretch(lines[w], j * wide + i, (from, to) => {

                    const low = Math.max(0, (from - origin[w]) / step[w]),
                        high = Math.min(long, (to - origin[w]) / step[w]);

                    for (let k = Math.floor(low); k < high; k++) {

                        const share = Math.min(high, k + 1) - Math.max(low, k);

                        if (share > 1e-9) visit(cell + Math.floor(k / SPLIT) * stride[w], piece + (k % SPLIT) * pieceStride[w], share);
                    }
                });
            }
        }
    };

    const places: number[] = [];

    for (let w = 0; w < 3; w++) {

        eachPiece(w, (cell) => {

            if (index[cell] < 0) index[cell] = places.push(cell) - 1;
        });
    }

    // Each direction sees a wall that it meets head-on exactly, and one along it only as full or empty.
    // So a sub-cell that some direction finds partly full takes its word for it.
    const shares = [0, 1, 2].map(() => new Float32Array(places.length * PIECES));

    for (let w = 0; w < 3; w++) eachPiece(w, (cell, piece, share) => void (shares[w][index[cell] * PIECES + piece] += share));

    const fill = new Uint8Array(places.length * PIECES);

    for (let i = 0; i < fill.length; i++) {

        let sum = 0,
            partial = 0,
            whole = 0;

        for (const list of shares) {

            const share = Math.min(1, list[i]);

            if (share > 0.004 && share < 0.996) {

                sum += share;
                partial++;
            } else whole += share;
        }

        fill[i] = Math.round(FULL * (partial ? sum / partial : whole / 3));
    }

    return { grid: compact({ origin, size, counts, cells: Uint32Array.from(places), index, fill }), lines };
}

/** Drops cells with next to nothing in them. */
function compact(grid: Grid): Grid {

    const kept: number[] = [];

    grid.cells.forEach((_, c) => {

        let sum = 0;

        for (let i = 0; i < PIECES; i++) sum += grid.fill[c * PIECES + i];

        if (sum > FULL * 0.5) kept.push(c);
    });

    return pick(grid, kept);
}

export function pick(grid: Grid, kept: number[]): Grid {

    const index = new Int32Array(grid.index.length).fill(-1);

    const cells = Uint32Array.from(kept, (c) => grid.cells[c]);

    cells.forEach((place, i) => (index[place] = i));

    const fill = new Uint8Array(kept.length * PIECES);

    kept.forEach((c, i) => fill.set(grid.fill.subarray(c * PIECES, (c + 1) * PIECES), i * PIECES));

    return { ...grid, cells, index, fill };
}

/** Joins all cells that meet at a place. */
export function joinAll({ counts, cells }: Pick<Grid, 'counts' | 'cells'>): Joints {

    const span = counts.map((n) => n + 1);

    const index = new Int32Array(span[0] * span[1] * span[2]).fill(-1);

    const corners = new Uint32Array(cells.length * 8);

    cells.forEach((place, c) => {

        for (let n = 0; n < 8; n++) index[(corners[c * 8 + n] = cornerPlace(counts, place, n))] = 0;
    });

    const nodes: number[] = [];

    // Neighbours in memory should be neighbours in space, for speed and for the sweeps.
    for (let place = 0; place < index.length; place++) if (index[place] === 0) index[place] = nodes.push(place) - 1;

    return { corners: corners.map((place) => index[place]), nodes: Uint32Array.from(nodes) };
}

/** Place of corner `n` of a cell among the nodes. */
function cornerPlace(counts: Grid['counts'], place: number, n: number) {

    const x = place % counts[0],
        y = Math.floor(place / counts[0]) % counts[1],
        z = Math.floor(place / (counts[0] * counts[1]));

    return x + (n & 1) + (counts[0] + 1) * (y + ((n >> 1) & 1) + (counts[1] + 1) * (z + ((n >> 2) & 1)));
}

/**
 * The same part in cells twice as large. A direction with a single cell left keeps it, so walls stay filled.
 * A gap stays open however narrow it is: the material on its two sides gets nodes of its own, and cells of
 * its own once the gap runs through the middle of a cell.
 */
export function coarsen(grid: Grid): Grid & Required<Pick<Grid, 'joints' | 'made'>> {

    const { origin, size, counts, cells, fill } = grid;

    const { corners, nodes } = grid.joints ?? joinAll(grid);

    const doubled = counts.map((n) => n > 1);

    const shift = doubled.map(Number);

    const half = counts.map((n) => Math.ceil(n / 2)) as [number, number, number];

    const sides = new Uint8Array(cells.length),
        into = new Uint32Array(cells.length);

    cells.forEach((place, c) => {

        const x = place % counts[0],
            y = Math.floor(place / counts[0]) % counts[1],
            z = Math.floor(place / (counts[0] * counts[1]));

        sides[c] = (x & shift[0]) + 2 * (y & shift[1]) + 4 * (z & shift[2]);
        into[c] = (x >> shift[0]) + half[0] * ((y >> shift[1]) + half[1] * (z >> shift[2]));
    });

    const around = listCells(corners, nodes.length);

    // Cells that share a node and lie in the same large cell go into it together.
    const links = separate(cells.length);

    for (let i = 0; i < nodes.length; i++) {

        for (let e = around.starts[i] + 1; e < around.starts[i + 1]; e++) {

            const c = around.list[e] >> 3;

            for (let f = around.starts[i]; f < e; f++) if (into[around.list[f] >> 3] === into[c]) link(links, around.list[f] >> 3, c);
        }
    }

    const index = new Int32Array(half[0] * half[1] * half[2]).fill(-1);

    const places: number[] = [];

    const parents = new Uint32Array(cells.length);

    for (let c = 0; c < cells.length; c++) {

        // The first of a group has the lowest number, so it has its large cell already.
        const first = firstOf(links, c);

        parents[c] = first < c ? parents[first] : (index[into[c]] = places.push(into[c]) - 1);
    }

    const sums = new Float32Array(places.length * PIECES);

    const share = 2 ** (shift[0] + shift[1] + shift[2]);

    parents.forEach((parent, c) => {

        const base = parent * PIECES;

        const ox = (sides[c] & 1) * (SPLIT / 2),
            oy = ((sides[c] >> 1) & 1) * (SPLIT / 2),
            oz = ((sides[c] >> 2) & 1) * (SPLIT / 2);

        for (let i = 0; i < PIECES; i++) {

            const x = ox + ((i % SPLIT) >> shift[0]),
                y = oy + ((Math.floor(i / SPLIT) % SPLIT) >> shift[1]),
                z = oz + (Math.floor(i / SPLIT ** 2) >> shift[2]);

            sums[base + x + SPLIT * (y + SPLIT * z)] += fill[c * PIECES + i] / share;
        }
    });

    const made = { parents, sides, doubled };

    return {
        origin,
        size: size.map((s, k) => s * 2 ** shift[k]) as [number, number, number],
        counts: half,
        cells: Uint32Array.from(places),
        index,
        fill: Uint8Array.from(sums, Math.round),
        joints: joinAlong(half, places, made, around),
        made,
    };
}

/** Joins large cells only where the small ones in them share a node, at the corners that move that node. */
function joinAlong(counts: Grid['counts'], cells: number[], made: Made, { starts, list }: ReturnType<typeof listCells>): Joints {

    const links = separate(cells.length * 8);

    const placeOf = links.map((i) => cornerPlace(counts, cells[i >> 3], i & 7));

    for (let i = 0; i + 1 < starts.length; i++) {

        const first = made.parents[list[starts[i]] >> 3] * 8;

        for (let e = starts[i] + 1; e < starts[i + 1]; e++) {

            const own = made.parents[list[e] >> 3] * 8;

            if (own === first) continue;

            weighCorners(made, list[e], (n) => {

                for (let m = first; m < first + 8; m++) if (placeOf[m] === placeOf[own + n]) link(links, m, own + n);
            });
        }
    }

    const order = links.filter((first, i) => first === i).sort((a, b) => placeOf[a] - placeOf[b] || a - b);

    const number = new Uint32Array(links.length);

    order.forEach((i, node) => (number[i] = node));

    return { corners: links.map((_, i) => number[firstOf(links, i)]), nodes: order.map((i) => placeOf[i]) };
}

/** What each corner of a large cell counts for at a corner of a small one in it, given as the small cell times 8 plus its corner. */
export function weighCorners({ sides, doubled }: Made, small: number, visit: (corner: number, weight: number) => void) {

    const side = sides[small >> 3];

    // Halves of the large cell from its low corner to that point, along each axis.
    const steps = (k: number) => (doubled[k] ? ((side >> k) & 1) + ((small >> k) & 1) : 2 * ((small >> k) & 1));

    const x = steps(0),
        y = steps(1),
        z = steps(2);

    for (let n = 0; n < 8; n++) {

        const weight = ((n & 1 ? x : 2 - x) * (n & 2 ? y : 2 - y) * (n & 4 ? z : 2 - z)) / 8;

        if (weight) visit(n, weight);
    }
}

/** Cells around every node, each with the corner that the node is: the cell times 8, plus the corner. */
export function listCells(corners: Uint32Array, nodes: number) {

    const starts = new Uint32Array(nodes + 1);

    for (const node of corners) starts[node + 1]++;

    for (let i = 0; i < nodes; i++) starts[i + 1] += starts[i];

    const next = starts.slice(),
        list = new Uint32Array(corners.length);

    corners.forEach((node, i) => (list[next[node]++] = i));

    return { starts, list };
}

/** Groups of cells that touch each other, largest first. */
export function bodies({ counts, cells, index }: Grid) {

    const group = new Int32Array(cells.length).fill(-1);

    const sizes: number[] = [];

    const stack: number[] = [];

    for (let start = 0; start < cells.length; start++) {

        if (group[start] >= 0) continue;

        const id = sizes.push(0) - 1;

        group[start] = id;
        stack.push(start);

        while (stack.length) {

            const c = stack.pop()!;

            sizes[id]++;

            const place = cells[c];

            const at = [place % counts[0], Math.floor(place / counts[0]) % counts[1], Math.floor(place / (counts[0] * counts[1]))];

            const stride = [1, counts[0], counts[0] * counts[1]];

            for (let k = 0; k < 3; k++) {

                for (const way of [-1, 1]) {

                    if (at[k] + way < 0 || at[k] + way >= counts[k]) continue;

                    const other = index[place + way * stride[k]];

                    if (other < 0 || group[other] >= 0) continue;
                    group[other] = id;
                    stack.push(other);
                }
            }
        }
    }

    return { group, sizes };
}
