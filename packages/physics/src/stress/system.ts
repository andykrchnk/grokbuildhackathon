import { type CellMatrix, type Element, cellMatrix, createElement, PIECES, solveSymmetric } from './element.ts';
import { coarsen, type Grid, joinAll, listCells, weighCorners } from './grid.ts';

import type { Samples } from './surface.ts';

/** A place where the part is held. A sliding hold only stops motion square to the skin. */
export interface Grip {
    samples: Samples;
    sliding: boolean;
    /** Share of the full stiffness. Next to nothing keeps a part from drifting without holding it. */
    part?: number;
}

/** Equations of one grid. Every node knows the nodes that share a cell with it, itself included. */
export interface Level {
    grid: Grid;
    element: Element;
    /** Nodes along each axis of the box. */
    span: readonly [number, number, number];
    /** Place in the box of every node in use. */
    nodes: Uint32Array;
    /** Where the neighbours of every node start in the list, and where the last ones end. */
    starts: Uint32Array;
    neighbours: Uint32Array;
    /** Stiffness between a node and each of its neighbours, a block of 3 × 3. */
    blocks: Float64Array;
    /** Inverse of the block of a node with itself. */
    inverse: Float64Array;
    /** Corner nodes of every cell, 8 per cell. */
    corners: Uint32Array;
    matrices: CellMatrix[];
    /** Matrix number of every cell. */
    matrixOf: Uint32Array;
    /** Nodes that a hold keeps in place. */
    held: Uint8Array;
    /** Cell that each sample of each grip lies in. */
    gripped: Int32Array[];
    /** How the nodes of the finer grid follow these, and how they feel the cells bend between their corners. */
    leads?: Leads;
    bends?: Bends;
    /** Nodes to settle together, or null when each settles alone. */
    columns?: Columns | null;
}

/** What each node counts for at the nodes of the finer grid. */
interface Leads {
    starts: Uint32Array;
    nodes: Uint32Array;
    weights: Float64Array;
}

/** One entry per cell and finer node that lies halfway along an edge, a side or the whole cell. */
interface Bends {
    cell: Uint32Array;
    node: Uint32Array;
    /** Directions in which the node lies halfway: 1 for x, 2 for y, 4 for z. */
    halfway: Uint8Array;
    /** Cells that share a node share its movement too, by how much material they have. */
    share: Float64Array;
}

/** Holds are springs this many times stiffer than the material next to them. */
const GRIP = 100;

/** Stiffness of a hold per area, for a modulus of 1. */
export const gripOf = ({ size }: Pick<Grid, 'size'>) => GRIP / Math.min(...size);

function createLevel(grid: Grid, poisson: number, grips: Grip[], grip: number, finer?: Level): Level {

    const element = createElement(grid.size, poisson);

    const span = grid.counts.map((n) => n + 1) as [number, number, number];

    const { corners, nodes } = grid.joints ?? joinAll(grid);

    const known = new Map<string, number>();

    const matrices: CellMatrix[] = [];

    const matrixOf = Uint32Array.from(grid.cells, (_, c) => {

        // Cells cut alike are common in a part made of straight and round extrusions.
        const key = String.fromCharCode(...grid.fill.subarray(c * PIECES, (c + 1) * PIECES));

        const found = known.get(key);

        if (found !== undefined) return found;

        const share = Float64Array.from(grid.fill.subarray(c * PIECES, (c + 1) * PIECES), (value) => value / 255);

        known.set(key, matrices.length);

        return matrices.push(cellMatrix(element, share)) - 1;
    });

    const level: Level = {
        grid,
        element,
        span,
        nodes,
        ...assemble(corners, nodes.length, matrices, matrixOf),
        inverse: new Float64Array(nodes.length * 9),
        corners,
        matrices,
        matrixOf,
        held: new Uint8Array(nodes.length),
        gripped: [],
    };

    // A grip stays with the material it is on, so its larger cells follow from the small ones.
    level.gripped = grips.map(({ samples }, g) =>
        finer && grid.made
            ? finer.gripped[g].map((cell) => (cell < 0 ? cell : grid.made!.parents[cell]))
            : Int32Array.from({ length: samples.count }, (_, s) => locate(level, samples.at, s * 3, samples.normal).cell),
    );

    addGrips(level, grips, grip);
    invertDiagonal(level);

    return level;
}

/** Adds up the stiffness of all cells, node by node. */
function assemble(corners: Uint32Array, count: number, matrices: CellMatrix[], matrixOf: Uint32Array) {

    const cells = listCells(corners, count);

    const starts = new Uint32Array(count + 1),
        found = new Uint32Array(corners.length * 8);

    const seen = new Int32Array(count).fill(-1);

    for (let i = 0; i < count; i++) {

        let end = starts[i];

        for (let e = cells.starts[i]; e < cells.starts[i + 1]; e++) {

            const cell = cells.list[e] & ~7;

            for (let b = 0; b < 8; b++) {

                const j = corners[cell + b];

                if (seen[j] === i) continue;
                seen[j] = i;
                found[end++] = j;
            }
        }

        // In order, so that a sweep walks through memory one way.
        found.subarray(starts[i], end).sort();
        starts[i + 1] = end;
    }

    const neighbours = found.slice(0, starts[count]);

    const blocks = new Float64Array(neighbours.length * 9);

    const slot = new Uint32Array(count);

    for (let i = 0; i < count; i++) {

        for (let s = starts[i]; s < starts[i + 1]; s++) slot[neighbours[s]] = s * 9;

        for (let e = cells.starts[i]; e < cells.starts[i + 1]; e++) {

            const cell = cells.list[e] >> 3,
                a = cells.list[e] & 7;

            const { stiffness } = matrices[matrixOf[cell]];

            for (let b = 0; b < 8; b++) {

                const at = slot[corners[cell * 8 + b]];

                for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) blocks[at + p * 3 + q] += stiffness[(a * 3 + p) * 24 + b * 3 + q];
            }
        }
    }

    return { starts, neighbours, blocks };
}

/** Where the block between two nodes starts, or -1 when they share no cell. */
function blockOf({ starts, neighbours }: Pick<Level, 'starts' | 'neighbours'>, i: number, j: number) {

    for (let s = starts[i]; s < starts[i + 1]; s++) if (neighbours[s] === j) return s * 9;

    return -1;
}

const shape = new Float64Array(8);

/** The cell at a point of the skin, and what each of its nodes counts for there. */
export function locate(level: Pick<Level, 'grid'>, at: ArrayLike<number>, i: number, normal?: ArrayLike<number>) {

    const { origin, size, counts, index } = level.grid;

    // A point on the wall between two cells belongs to the one with the material.
    const inward = (k: number) => (at[i + k] - (normal ? normal[i + k] * size[k] * 0.02 : 0) - origin[k]) / size[k];

    const start = [0, 1, 2].map((k) => Math.min(counts[k] - 1, Math.max(0, Math.floor(inward(k)))));

    let cell = -1,
        best = Infinity,
        place = start;

    for (let reach = 0; reach < 3 && cell < 0; reach++) {

        for (let z = Math.max(0, start[2] - reach); z <= Math.min(counts[2] - 1, start[2] + reach); z++) {

            for (let y = Math.max(0, start[1] - reach); y <= Math.min(counts[1] - 1, start[1] + reach); y++) {

                for (let x = Math.max(0, start[0] - reach); x <= Math.min(counts[0] - 1, start[0] + reach); x++) {

                    const found = index[x + counts[0] * (y + counts[1] * z)];

                    if (found < 0) continue;

                    const d = Math.hypot(x + 0.5 - inward(0), y + 0.5 - inward(1), z + 0.5 - inward(2));

                    if (d >= best) continue;
                    best = d;
                    cell = found;
                    place = [x, y, z];
                }
            }
        }
    }

    return { cell, shape: shapeAt(level.grid, place, at, i) };
}

/** What each corner of the cell at a place counts for at a point. */
function shapeAt({ origin, size }: Grid, place: number[], at: ArrayLike<number>, i: number) {

    const local = [0, 1, 2].map((k) => Math.min(1.5, Math.max(-1.5, 2 * ((at[i + k] - origin[k]) / size[k] - place[k]) - 1)));

    for (let n = 0; n < 8; n++) shape[n] = ((1 + (n & 1 ? local[0] : -local[0])) * (1 + (n & 2 ? local[1] : -local[1])) * (1 + (n & 4 ? local[2] : -local[2]))) / 8;

    return shape;
}

function addGrips(level: Level, grips: Grip[], stiffness: number) {

    const { grid, corners, blocks, held, gripped } = level;

    const { counts, cells } = grid;

    grips.forEach(({ samples, sliding, part = 1 }, g) => {

        for (let s = 0; s < samples.count; s++) {

            const cell = gripped[g][s];

            if (cell < 0) continue;

            const place = cells[cell];

            shapeAt(grid, [place % counts[0], Math.floor(place / counts[0]) % counts[1], Math.floor(place / (counts[0] * counts[1]))], samples.at, s * 3);

            const weight = stiffness * part * samples.area[s];

            const n = samples.normal.subarray(s * 3, s * 3 + 3);

            for (let a = 0; a < 8; a++) {

                const node = corners[cell * 8 + a];

                if (part === 1 && shape[a] > 1e-6) held[node] = 1;

                for (let b = 0; b < 8; b++) {

                    const at = blockOf(level, node, corners[cell * 8 + b]);

                    const value = weight * shape[a] * shape[b];

                    if (sliding) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) blocks[at + i * 3 + j] += value * n[i] * n[j];
                    else for (let i = 0; i < 3; i++) blocks[at + i * 4] += value;
                }
            }
        }
    });
}

function invertDiagonal(level: Level) {

    const { blocks, inverse, nodes } = level;

    for (let i = 0; i < nodes.length; i++) {

        const at = blockOf(level, i, i);

        const [a, b, c, d, e, f, g, h, k] = blocks.subarray(at, at + 9);

        const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);

        inverse.set(
            [
                (e * k - f * h) / det,
                (c * h - b * k) / det,
                (b * f - c * e) / det,
                (f * g - d * k) / det,
                (a * k - c * g) / det,
                (c * d - a * f) / det,
                (d * h - e * g) / det,
                (b * g - a * h) / det,
                (a * e - b * d) / det,
            ],
            i * 9,
        );
    }
}

/** out = K · u */
export function apply({ starts, neighbours, blocks, nodes }: Level, u: Float64Array, out: Float64Array) {

    for (let i = 0; i < nodes.length; i++) {

        let x = 0,
            y = 0,
            z = 0;

        for (let s = starts[i]; s < starts[i + 1]; s++) {

            const j = neighbours[s] * 3,
                at = s * 9;

            const ux = u[j],
                uy = u[j + 1],
                uz = u[j + 2];

            x += blocks[at] * ux + blocks[at + 1] * uy + blocks[at + 2] * uz;
            y += blocks[at + 3] * ux + blocks[at + 4] * uy + blocks[at + 5] * uz;
            z += blocks[at + 6] * ux + blocks[at + 7] * uy + blocks[at + 8] * uz;
        }

        out[i * 3] = x;
        out[i * 3 + 1] = y;
        out[i * 3 + 2] = z;
    }
}

/** Nodes across a thin wall, settled together: on their own they fight each other over every bend. */
interface Columns {
    size: number;
    /** Nodes of every column, or -1 where one is missing. */
    nodes: Int32Array;
    /** Inverse of the equations of every column among themselves. */
    inverse: Float64Array;
}

/** Walls of this many cells or fewer are settled in columns. */
const THIN = 3;

function findColumns(level: Level): Columns | undefined {

    const { grid, span, nodes, corners, blocks } = level;

    const axis = grid.counts.indexOf(Math.min(...grid.counts));

    if (grid.counts[axis] > THIN || Math.max(...grid.counts) <= THIN) return undefined;

    const stride = [1, span[0], span[0] * span[1]][axis],
        size = span[axis];

    // The node one step further through the wall. Where a gap splits the wall in two, one side goes on and the other starts anew.
    const next = new Int32Array(nodes.length).fill(-1);

    corners.forEach((node, i) => {

        if (!(i & (1 << axis))) next[node] = corners[i + (1 << axis)];
    });

    const list: number[] = [];

    const isTaken = new Uint8Array(nodes.length);

    for (let first = 0; first < nodes.length; first++) {

        if (isTaken[first]) continue;

        const column = new Array<number>(size).fill(-1);

        for (let i = first; i >= 0 && !isTaken[i]; i = next[i]) {

            column[Math.floor(nodes[i] / stride) % size] = i;
            isTaken[i] = 1;
        }

        list.push(...column);
    }

    const count = list.length / size,
        width = size * 3;

    const inverse = new Float64Array(count * width * width);

    for (let c = 0; c < count; c++) {

        const a = new Float64Array(width * width),
            unit = new Float64Array(width * width);

        for (let i = 0; i < width; i++) unit[i * width + i] = 1;

        for (let i = 0; i < size; i++) {

            const node = list[c * size + i];

            for (let j = 0; j < size; j++) {

                const other = list[c * size + j];

                const at = node < 0 || other < 0 || Math.abs(j - i) > 1 ? -1 : blockOf(level, node, other);

                for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) a[(i * 3 + p) * width + j * 3 + q] = at >= 0 ? blocks[at + p * 3 + q] : i === j && p === q ? 1 : 0;
            }
        }

        solveSymmetric(a, width, unit, width);
        inverse.set(unit, c * width * width);
    }

    return { size, nodes: Int32Array.from(list), inverse };
}

function sweepColumns({ starts, neighbours, blocks }: Level, { size, nodes, inverse }: Columns, u: Float64Array, load: Float64Array, isBack: boolean) {

    const count = nodes.length / size,
        width = size * 3;

    const left = new Float64Array(width);

    for (let step = 0; step < count; step++) {

        const c = isBack ? count - 1 - step : step;

        for (let i = 0; i < size; i++) {

            const node = nodes[c * size + i];

            let x = 0,
                y = 0,
                z = 0;

            if (node >= 0) {

                x = load[node * 3];
                y = load[node * 3 + 1];
                z = load[node * 3 + 2];

                for (let s = starts[node]; s < starts[node + 1]; s++) {

                    const j = neighbours[s] * 3,
                        at = s * 9;

                    const ux = u[j],
                        uy = u[j + 1],
                        uz = u[j + 2];

                    x -= blocks[at] * ux + blocks[at + 1] * uy + blocks[at + 2] * uz;
                    y -= blocks[at + 3] * ux + blocks[at + 4] * uy + blocks[at + 5] * uz;
                    z -= blocks[at + 6] * ux + blocks[at + 7] * uy + blocks[at + 8] * uz;
                }
            }

            left[i * 3] = x;
            left[i * 3 + 1] = y;
            left[i * 3 + 2] = z;
        }

        const from = c * width * width;

        for (let i = 0; i < width; i++) {

            const node = nodes[c * size + Math.floor(i / 3)];

            if (node < 0) continue;

            let sum = 0;

            for (let j = 0; j < width; j++) sum += inverse[from + i * width + j] * left[j];
            u[node * 3 + (i % 3)] += sum;
        }
    }
}

/** One sweep that settles node after node, forwards or backwards. */
function sweep(level: Level, u: Float64Array, load: Float64Array, isBack: boolean) {

    if (level.columns === undefined) level.columns = findColumns(level) ?? null;

    if (level.columns) return sweepColumns(level, level.columns, u, load, isBack);

    const { starts, neighbours, blocks, inverse, nodes } = level;

    for (let step = 0; step < nodes.length; step++) {

        const i = isBack ? nodes.length - 1 - step : step;

        let x = load[i * 3],
            y = load[i * 3 + 1],
            z = load[i * 3 + 2];

        for (let s = starts[i]; s < starts[i + 1]; s++) {

            const j = neighbours[s] * 3,
                at = s * 9;

            if (j === i * 3) continue;

            const ux = u[j],
                uy = u[j + 1],
                uz = u[j + 2];

            x -= blocks[at] * ux + blocks[at + 1] * uy + blocks[at + 2] * uz;
            y -= blocks[at + 3] * ux + blocks[at + 4] * uy + blocks[at + 5] * uz;
            z -= blocks[at + 6] * ux + blocks[at + 7] * uy + blocks[at + 8] * uz;
        }

        const d = i * 9;

        u[i * 3] = inverse[d] * x + inverse[d + 1] * y + inverse[d + 2] * z;
        u[i * 3 + 1] = inverse[d + 3] * x + inverse[d + 4] * y + inverse[d + 5] * z;
        u[i * 3 + 2] = inverse[d + 6] * x + inverse[d + 7] * y + inverse[d + 8] * z;
    }
}

function findLeads(fine: Level, coarse: Level): Leads {

    const starts = new Uint32Array(fine.nodes.length + 1);

    const nodes: number[] = [],
        weights: number[] = [];

    const { starts: first, list } = listCells(fine.corners, fine.nodes.length);

    const made = coarse.grid.made!;

    for (let i = 0; i < fine.nodes.length; i++) {

        // Any cell with the node will do: the large cells around it share the corners that count there.
        const small = list[first[i]];

        weighCorners(made, small, (corner, weight) => {

            nodes.push(coarse.corners[made.parents[small >> 3] * 8 + corner]);
            weights.push(weight);
        });

        starts[i + 1] = nodes.length;
    }

    return { starts, nodes: Uint32Array.from(nodes), weights: Float64Array.from(weights) };
}

function findBends(fine: Level, coarse: Level): Bends {

    const { grid, matrices, matrixOf } = coarse;

    const { parents, sides, doubled } = grid.made!;

    const cell: number[] = [],
        node: number[] = [],
        halfway: number[] = [],
        volume: number[] = [];

    const total = new Float64Array(fine.nodes.length);

    const seen = new Int32Array(fine.nodes.length).fill(-1);

    const order = Uint32Array.from(parents, (_, c) => c).sort((a, b) => parents[a] - parents[b]);

    for (const c of order) {

        const parent = parents[c];

        for (let n = 0; n < 8; n++) {

            const i = fine.corners[c * 8 + n];

            // A node lies halfway where its cell takes up the near half and it is on the far side, or the other way round.
            const code = (sides[c] ^ n) & ((doubled[0] ? 1 : 0) | (doubled[1] ? 2 : 0) | (doubled[2] ? 4 : 0));

            // A held node stays put however the cell around it bends.
            if (!code || seen[i] === parent || fine.held[i]) continue;

            seen[i] = parent;
            cell.push(parent);
            node.push(i);
            halfway.push(code);
            volume.push(matrices[matrixOf[parent]].volume);
            total[i] += volume[volume.length - 1];
        }
    }

    return {
        cell: Uint32Array.from(cell),
        node: Uint32Array.from(node),
        halfway: Uint8Array.from(halfway),
        share: Float64Array.from(volume, (v, e) => (total[node[e]] ? v / total[node[e]] : 0)),
    };
}

/** Passes on how the coarse cells bend. Without it a thin wall would look far too stiff from the coarse grid. */
function transferBends(coarse: Level, { cell, node, halfway, share }: Bends, from: Float64Array, to: Float64Array, isUp: boolean) {

    const { corners, matrices, matrixOf } = coarse;

    const bend = new Float64Array(9);

    for (let e = 0; e < cell.length;) {

        const c = cell[e];

        const { recovery } = matrices[matrixOf[c]];

        bend.fill(0);

        if (isUp) {

            for (let n = 0; n < 8; n++) {

                for (let k = 0; k < 3; k++) {

                    const value = from[corners[c * 8 + n] * 3 + k];

                    for (let i = 0; i < 9; i++) bend[i] += recovery[i * 24 + n * 3 + k] * value;
                }
            }
        }

        for (; e < cell.length && cell[e] === c; e++) {

            const i = node[e] * 3;

            for (let axis = 0; axis < 3; axis++) {

                if (!(halfway[e] & (1 << axis))) continue;

                for (let k = 0; k < 3; k++) {

                    if (isUp) to[i + k] += share[e] * bend[axis * 3 + k];
                    else bend[axis * 3 + k] += share[e] * from[i + k];
                }
            }
        }

        if (isUp) continue;

        for (let n = 0; n < 8; n++) {

            for (let k = 0; k < 3; k++) {

                let sum = 0;

                for (let i = 0; i < 9; i++) sum += recovery[i * 24 + n * 3 + k] * bend[i];
                to[corners[c * 8 + n] * 3 + k] += sum;
            }
        }
    }
}

/** Adds the coarse values to the fine nodes, or gathers fine values on the coarse nodes. */
function transfer(fine: Level, coarse: Level, from: Float64Array, to: Float64Array, isUp: boolean) {

    transferBends(coarse, (coarse.bends ??= findBends(fine, coarse)), from, to, isUp);

    const { starts, nodes, weights } = (coarse.leads ??= findLeads(fine, coarse));

    for (let i = 0; i < fine.nodes.length; i++) {

        for (let e = starts[i]; e < starts[i + 1]; e++) {

            const [a, b] = isUp ? [i * 3, nodes[e] * 3] : [nodes[e] * 3, i * 3];

            to[a] += weights[e] * from[b];
            to[a + 1] += weights[e] * from[b + 1];
            to[a + 2] += weights[e] * from[b + 2];
        }
    }
}

export interface System {
    levels: Level[];
    /** Factor of the coarsest equations. */
    base: Float64Array;
    work: Record<'load' | 'u' | 'left' | 'move' | 'pull', Float64Array>[];
}

const BASE_NODES = 130;

/** Prepares the equations of a part for a modulus of 1. */
export function createSystem(grid: Grid, poisson: number, grips: Grip[]): System {

    const grip = gripOf(grid);

    const levels = [createLevel(grid, poisson, grips, grip)];

    while (levels.at(-1)!.nodes.length > BASE_NODES && Math.max(...levels.at(-1)!.grid.counts) > 1)
        levels.push(createLevel(coarsen(levels.at(-1)!.grid), poisson, grips, grip, levels.at(-1)));

    return {
        levels,
        base: factor(levels.at(-1)!),
        work: levels.map(({ nodes }) => {

            const empty = () => new Float64Array(nodes.length * 3);

            return { load: empty(), u: empty(), left: empty(), move: empty(), pull: empty() };
        }),
    };
}

/** Cholesky factor of a small set of equations, in full. */
function factor({ nodes, starts, neighbours, blocks }: Level) {

    const n = nodes.length * 3;

    const a = new Float64Array(n * n);

    for (let i = 0; i < nodes.length; i++) {

        for (let s = starts[i]; s < starts[i + 1]; s++)
            for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) a[(i * 3 + p) * n + neighbours[s] * 3 + q] = blocks[s * 9 + p * 3 + q];
    }

    let trace = 0;

    for (let i = 0; i < n; i++) trace = Math.max(trace, a[i * n + i]);

    for (let j = 0; j < n; j++) {

        for (let i = j; i < n; i++) {

            let sum = a[i * n + j];

            for (let k = 0; k < j; k++) sum -= a[i * n + k] * a[j * n + k];

            if (i === j) a[i * n + i] = Math.sqrt(Math.max(sum, trace * 1e-13));
            else a[i * n + j] = sum / a[j * n + j];
        }
    }

    return a;
}

function solveBase(a: Float64Array, load: Float64Array, u: Float64Array) {

    const n = load.length;

    for (let i = 0; i < n; i++) {

        let sum = load[i];

        for (let k = 0; k < i; k++) sum -= a[i * n + k] * u[k];
        u[i] = sum / a[i * n + i];
    }

    for (let i = n - 1; i >= 0; i--) {

        u[i] /= a[i * n + i];

        for (let k = 0; k < i; k++) u[k] -= a[i * n + k] * u[i];
    }
}

/** A rough answer: settle, pass what is left to a coarser grid, add its answer, settle again. */
function cycle(system: System, at: number) {

    const { load, u, left, move, pull } = system.work[at];

    const level = system.levels[at];

    if (at === system.levels.length - 1) return solveBase(system.base, load, u);

    const next = system.work[at + 1];

    u.fill(0);

    // Thin walls bend in ways that only the coarse grids see, so those are asked twice.
    for (let turn = 0; turn < (at ? 2 : 1); turn++) {

        sweep(level, u, load, false);
        sweep(level, u, load, true);
        apply(level, u, left);

        for (let i = 0; i < left.length; i++) left[i] = load[i] - left[i];

        next.load.fill(0);
        transfer(level, system.levels[at + 1], left, next.load, false);
        cycle(system, at + 1);
        move.fill(0);
        transfer(level, system.levels[at + 1], next.u, move, true);
        apply(level, move, pull);

        // Coarse cells at the edge of a part are too soft or too stiff, so go only as far as it helps.
        const reach = product(move, left) / product(move, pull);

        if (Number.isFinite(reach)) for (let i = 0; i < u.length; i++) u[i] += reach * move[i];
        sweep(level, u, load, false);
        sweep(level, u, load, true);
    }
}

/** One round of the grids: a quick guess at what the load does, close enough to lead a search. */
export function guide(system: System, at: number, load: Float64Array) {

    system.work[at].load.set(load);
    cycle(system, at);

    return system.work[at].u.slice();
}

interface Solution {
    /** Displacement of every node for a modulus of 1. */
    u: Float64Array;
    /** What is still wrong, as a share of the whole deformation. */
    left: number;
}

interface SolveOptions {
    tolerance?: number;
    limit?: number;
    /** Which grid to solve on, 0 being the finest. */
    at?: number;
    start?: Float64Array;
}

/**
 * Finds how the part moves under a load. The error is judged by the energy in it, which is what the
 * stress depends on: the forces left over say little about a slender part, where tiny ones bend it far.
 */
export function solve(system: System, load: Float64Array, { tolerance = 1e-4, limit = 300, at = 0, start }: SolveOptions = {}): Solution {

    const level = system.levels[at];

    const size = load.length;

    const u = start ? start.slice() : new Float64Array(size);

    const r = load.slice(),
        q = new Float64Array(size),
        p = new Float64Array(size),
        before = new Float64Array(size);

    if (start) {

        apply(level, u, q);

        for (let i = 0; i < size; i++) r[i] -= q[i];
    }

    const { load: ask, u: z } = system.work[at];

    let rz = 0,
        left = 1;

    for (let round = 0; round <= limit; round++) {

        ask.set(r);
        cycle(system, at);

        const next = product(r, z);

        const energy = Math.abs(product(u, load) || next);

        left = energy ? Math.sqrt(Math.abs(next) / energy) : 0;

        if (left <= tolerance || round === limit) break;

        // The guide is not quite the same linear map every time, so correct for that.
        const beta = round ? Math.max(0, (next - product(before, z)) / rz) : 0;

        rz = next;

        for (let i = 0; i < size; i++) p[i] = z[i] + beta * p[i];
        apply(level, p, q);

        const alpha = rz / product(p, q);

        if (!Number.isFinite(alpha)) break;

        before.set(r);

        for (let i = 0; i < size; i++) {

            u[i] += alpha * p[i];
            r[i] -= alpha * q[i];
        }
    }

    return { u, left };
}

export function product(a: Float64Array, b: Float64Array) {

    let sum = 0;

    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];

    return sum;
}

/** Gathers the forces of one level on the nodes of the next coarser one. */
export function gather(system: System, at: number, load: Float64Array) {

    const coarse = new Float64Array(system.levels[at + 1].nodes.length * 3);

    transfer(system.levels[at], system.levels[at + 1], load, coarse, false);

    return coarse;
}

/** Carries an answer from one level to the next finer one. */
export function refineAnswer(system: System, at: number, u: Float64Array) {

    const fine = new Float64Array(system.levels[at - 1].nodes.length * 3);

    transfer(system.levels[at - 1], system.levels[at], u, fine, true);

    return fine;
}
