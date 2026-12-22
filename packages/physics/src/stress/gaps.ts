import { PIECES, SPLIT } from './element.ts';
import { firstOf, link, separate } from './groups.ts';
import { type Crossings, eachStretch } from './lines.ts';

import type { Grid } from './grid.ts';
import type { Surface } from './surface.ts';

export interface Gaps {
    /**
     * Width in mm of the narrowest slot that the cells close, so the part counts as solid there.
     * Zero when no line crosses it from wall to wall.
     */
    slot?: number;
    /** Points in shallow grooves that are closed. They only hide how high the stress gets there. */
    grooves: Float64Array;
}

/** Gaps in mm up to this wide are rounding in the drawing. Its two sides touch. */
const TOUCHING = 1e-4;

/** How many cells away the two sides of a gap may join for it to be a groove. */
const SHALLOW = 3;

/** How far a thin wall may be from where the line beside it says, in cells. */
const SAME = 0.1;

/** Lines along one axis with every stretch of material on them, in cells from the low end of the box. */
export interface Stretches {
    /** First stretch of every line. */
    starts: Uint32Array;
    from: Float64Array;
    to: Float64Array;
    /** Triangles through which the line enters and leaves the material. */
    enter: Uint32Array;
    leave: Uint32Array;
    /** First piece of every stretch. It has one piece in every cell that it passes through. */
    pieces: Uint32Array;
}

/** Every stretch of material on the lines along all three axes. */
export function listStretches(crossed: Crossings[], { origin, size, counts }: Pick<Grid, 'origin' | 'size' | 'counts'>): Stretches[] {

    let total = 0;

    return crossed.map((list, w) => {

        const starts = new Uint32Array(list.starts.length);

        const from: number[] = [],
            to: number[] = [],
            enter: number[] = [],
            leave: number[] = [];

        const inCells = (value: number) => Math.min(counts[w], Math.max(0, (value - origin[w]) / size[w]));

        for (let line = 0; line + 1 < starts.length; line++) {

            eachStretch(list, line, (low, high, i, j) => {

                const start = inCells(low),
                    end = inCells(high);

                const last = to.length - 1;

                if (last >= starts[line] && (start - to[last]) * size[w] < TOUCHING) {

                    to[last] = end;
                    leave[last] = list.walls[j];
                } else if (end - start > 1e-6) {

                    from.push(start);
                    to.push(end);
                    enter.push(list.walls[i]);
                    leave.push(list.walls[j]);
                }
            });

            starts[line + 1] = from.length;
        }

        const pieces = new Uint32Array(from.length + 1);

        pieces[0] = total;

        for (let s = 0; s < from.length; s++) pieces[s + 1] = pieces[s] + Math.ceil(to[s]) - Math.floor(from[s]);

        total = pieces[from.length];

        return { starts, from: Float64Array.from(from), to: Float64Array.from(to), enter: Uint32Array.from(enter), leave: Uint32Array.from(leave), pieces };
    });
}

/**
 * Finds gaps that these cells close. Cells hold together wherever they share a corner, so a gap is closed at
 * a corner when the material in the cells around it does not hang together there by itself.
 */
export function findGaps(surface: Surface, axes: Stretches[], grid: Grid, nodes: Uint32Array): Gaps {

    const { counts, cells, index } = grid;

    const { pieces: last } = axes[2];

    const total = last[last.length - 1];

    const cellOf = new Int32Array(total).fill(-1),
        weight = new Float32Array(total);

    // Which stretch each point of a fine lattice lies on, along every axis.
    const owners = axes.map(() => new Int32Array(cells.length * PIECES).fill(-1));

    axes.forEach(({ from, to, pieces, starts }, w) => {

        const { place, inside, stride } = columns(counts, w);

        for (let line = 0; line + 1 < starts.length; line++) {

            for (let s = starts[line]; s < starts[line + 1]; s++) {

                for (let p = pieces[s], layer = Math.floor(from[s]); p < pieces[s + 1]; p++, layer++) {

                    const cell = index[place(line) + layer * stride];

                    if (cell < 0) continue;

                    const low = Math.max(from[s] - layer, 0) * SPLIT,
                        high = Math.min(to[s] - layer, 1) * SPLIT;

                    cellOf[p] = cell;
                    weight[p] = (high - low) / (3 * PIECES);

                    for (let k = Math.ceil(low - 0.5); k + 0.5 < high; k++) owners[w][cell * PIECES + inside(line) + k * SPLIT ** w] = s;
                }
            }
        }
    });

    const links = separate(total);

    // Lines that meet inside the material are in the same piece of it.
    cells.forEach((at, c) => {

        const layers = [at % counts[0], Math.floor(at / counts[0]) % counts[1], Math.floor(at / (counts[0] * counts[1]))];

        for (let i = c * PIECES; i < (c + 1) * PIECES; i++) {

            let known = -1;

            for (let w = 0; w < 3; w++) {

                const s = owners[w][i];

                if (s < 0) continue;

                const p = axes[w].pieces[s] + layers[w] - Math.floor(axes[w].from[s]);

                if (known >= 0) link(links, known, p);
                known = p;
            }
        }
    });

    const beside: number[] = [];

    for (let w = 0; w < 3; w++) {

        eachSliver(surface, axes, owners, grid, w, (p, q) => {

            if (cellOf[p] < 0 || cellOf[q] < 0) return;

            if (cellOf[p] === cellOf[q]) link(links, p, q);
            else beside.push(p, q);
        });
    }

    // From here on there are only lumps: all pieces that hang together inside one cell.
    const lumpOf = links.map((_, p) => firstOf(links, p));

    const joined = createPairs(total);

    for (const { pieces } of axes) {

        for (let s = 0; s + 1 < pieces.length; s++) {

            for (let p = pieces[s] + 1; p < pieces[s + 1]; p++) if (cellOf[p - 1] >= 0 && cellOf[p] >= 0) joined.add(lumpOf[p - 1], lumpOf[p]);
        }
    }

    for (let i = 0; i < beside.length; i += 2) joined.add(lumpOf[beside[i]], lumpOf[beside[i + 1]]);

    const volume = new Float32Array(total);

    for (let p = 0; p < total; p++) volume[lumpOf[p]] += weight[p];

    const lumps: number[][] = Array.from(cells, () => []);

    for (let p = 0; p < total; p++) if (cellOf[p] >= 0 && lumpOf[p] === p) lumps[cellOf[p]].push(p);

    return tellApart({ surface, axes, grid, nodes, lumps, lumpOf, cellOf, volume, joined });
}

interface Case {
    surface: Surface;
    axes: Stretches[];
    grid: Grid;
    nodes: Uint32Array;
    /** Lumps in every cell. */
    lumps: number[][];
    lumpOf: Uint32Array;
    cellOf: Int32Array;
    /** Share of its cell that each lump fills. */
    volume: Float32Array;
    /** Which lumps go on in the next cell. */
    joined: Pairs;
}

/** Looks at the lumps around every corner of the cells. Where they do not hang together, a slot or a groove is closed. */
function tellApart({ surface, axes, grid, nodes, lumps, lumpOf, cellOf, volume, joined }: Case): Gaps {

    const { origin, size, counts, cells, index } = grid;

    const reached = new Int32Array(lumpOf.length).fill(-1);

    let visit = 0,
        width = Infinity,
        isShut = false;

    const isNear = (cell: number, node: number[], reach: number) => {

        const at = cells[cell];

        const x = (at % counts[0]) - node[0],
            y = (Math.floor(at / counts[0]) % counts[1]) - node[1],
            z = Math.floor(at / (counts[0] * counts[1])) - node[2];

        return x >= -reach && x < reach && y >= -reach && y < reach && z >= -reach && z < reach;
    };

    /** Marks what hangs together with a lump through cells no further away than this, and says how many cells it would fill. */
    const spread = (from: number, node: number[], reach: number) => {

        visit++;
        reached[from] = visit;

        const queue = [from];

        let sum = 0;

        while (queue.length) {

            const lump = queue.pop()!;

            sum += volume[lump];

            joined.each(lump, (other) => {

                if (reached[other] === visit || !isNear(cellOf[other], node, reach)) return;

                reached[other] = visit;
                queue.push(other);
            });
        }

        return sum;
    };

    const isReached = (lump: number) => reached[lump] === visit;

    const grooves: number[] = [];

    const row = counts[0] + 1,
        level = row * (counts[1] + 1);

    for (const at of nodes) {

        const node = [at % row, Math.floor(at / row) % (counts[1] + 1), Math.floor(at / level)];

        const near: number[] = [];

        for (let n = 0; n < 8; n++) {

            const x = node[0] - (n & 1),
                y = node[1] - ((n >> 1) & 1),
                z = node[2] - ((n >> 2) & 1);

            if (x < 0 || y < 0 || z < 0 || x >= counts[0] || y >= counts[1] || z >= counts[2]) continue;

            const cell = index[x + counts[0] * (y + counts[1] * z)];

            if (cell >= 0) near.push(...lumps[cell]);
        }

        if (near.length < 2) continue;

        spread(near[0], node, 1);

        if (near.every(isReached)) continue;

        // A crumb at the skin that lost touch with its part does not close anything.
        const sides = near.filter((lump) => spread(lump, node, SHALLOW) > 1);

        if (sides.length < 2) continue;

        spread(sides[0], node, SHALLOW);

        const isShallow = sides.every(isReached);

        // The two sides of a groove are known only from here, without its end.
        if (isShallow) spread(sides[0], node, 1);

        const across = widthAt(surface, axes, grid, node, (p) => isReached(lumpOf[p]));

        if (!isShallow) {

            isShut = true;
            width = Math.min(width, across);
        }
        // The skin of a solid part goes in and out of the cells too, but no line leaves it and comes back.
        else if (Number.isFinite(across)) grooves.push(...node.map((n, k) => origin[k] + n * size[k]));
    }

    return { ...(isShut && { slot: Number.isFinite(width) ? width : 0 }), grooves: Float64Array.from(grooves) };
}

/** Narrowest way across a gap beside a corner of the cells, from material on one side of it to material on the other. */
function widthAt({ flats }: Surface, axes: Stretches[], { size, counts }: Grid, node: number[], isOnOneSide: (piece: number) => boolean) {

    let width = Infinity;

    axes.forEach(({ starts, from, to, enter, leave, pieces }, w) => {

        const u = (w + 1) % 3,
            v = (w + 2) % 3;

        for (let j = Math.max(0, node[v] - 1) * SPLIT; j < Math.min(counts[v], node[v] + 1) * SPLIT; j++) {

            for (let i = Math.max(0, node[u] - 1) * SPLIT; i < Math.min(counts[u], node[u] + 1) * SPLIT; i++) {

                const line = j * counts[u] * SPLIT + i;

                for (let s = starts[line]; s + 1 < starts[line + 1]; s++) {

                    if (to[s] <= node[w] - 1 || from[s + 1] >= node[w] + 1 || isOnOneSide(pieces[s + 1] - 1) === isOnOneSide(pieces[s + 1])) continue;

                    const lean = (flats[leave[s] * 3 + w] - flats[enter[s + 1] * 3 + w]) / 2;

                    width = Math.min(width, (from[s + 1] - to[s]) * size[w] * lean);
                }
            }
        }
    });

    return width;
}

/**
 * A thin layer of material at the edge of a cell may hold no point of the lattice. Lines beside each other
 * belong together there when they do so at the nearest point, or when both go through the same thin wall.
 */
function eachSliver({ flats }: Surface, axes: Stretches[], owners: Int32Array[], { size, counts, index }: Grid, w: number, visit: (p: number, q: number) => void) {

    const { starts, from, to, enter, leave, pieces } = axes[w];

    const { place, inside, stride } = columns(counts, w);

    const pieceOf = (s: number, layer: number) => Math.min(pieces[s + 1] - 1, pieces[s] + Math.max(0, layer - Math.floor(from[s])));

    const wide = counts[(w + 1) % 3] * SPLIT;

    for (const [across, step] of [
        [(w + 1) % 3, 1],
        [(w + 2) % 3, wide],
    ]) {

        const ownerAt = (line: number, k: number) => {

            const cell = index[place(line) + Math.floor(k / SPLIT) * stride];

            return cell < 0 ? -1 : owners[across][cell * PIECES + inside(line) + (k % SPLIT) * SPLIT ** w];
        };

        /** How far a wall climbs from one line to the next, in cells. */
        const climb = (wall: number) => {

            const facing = flats[wall * 3 + w];

            return Math.abs(facing) < 0.57 ? NaN : ((-flats[wall * 3 + across] / facing) * size[across]) / SPLIT / size[w];
        };

        for (let line = 0; line + step + 1 < starts.length; line++) {

            const other = line + step;

            if (step === 1 && !(other % wide)) continue;

            for (let s = starts[line]; s < starts[line + 1]; s++) {

                for (let t = starts[other]; t < starts[other + 1]; t++) {

                    const low = Math.max(from[s], from[t]),
                        high = Math.min(to[s], to[t]);

                    const first = Math.ceil(low * SPLIT - 0.5),
                        last = Math.floor(high * SPLIT - 0.5);

                    if (high > low && first <= last) {

                        for (const [layer, k] of [
                            [Math.floor(low), first],
                            [Math.ceil(high) - 1, last],
                        ]) {

                            if (Math.floor(k / SPLIT) === layer) continue;

                            const owner = ownerAt(line, k);

                            if (owner >= 0 && owner === ownerAt(other, k)) visit(pieceOf(s, layer), pieceOf(t, layer));
                        }

                        continue;
                    }

                    const start = from[s] + climb(enter[s]),
                        end = to[s] + climb(leave[s]);

                    if (Math.abs(start - from[t]) < SAME && Math.abs(end - to[t]) < SAME) {

                        for (let layer = Math.floor(from[t]); layer < to[t]; layer++) visit(pieceOf(s, layer), pieceOf(t, layer));
                    }
                }
            }
        }
    }
}

/** Places of cells in walls that are thinner than this share of a cell, each with the thickness there as a share of a cell. */
export function findThin({ flats }: Surface, axes: Stretches[], { size, counts }: Grid, limit: number) {

    const found = new Map<number, number>();

    axes.forEach(({ starts, from, to, enter, leave }, w) => {

        const { place, stride } = columns(counts, w);

        const seen = new Map<number, { lines: number; sum: number }>();

        for (let line = 0; line + 1 < starts.length; line++) {

            for (let s = starts[line]; s < starts[line + 1]; s++) {

                if (to[s] - from[s] > 2 * limit) continue;

                const [a, b] = [enter[s] * 3, leave[s] * 3];

                // Halfway between how both sides face. They are parallel in a wall, and not at an edge.
                const facing = [0, 1, 2].map((k) => (flats[b + k] - flats[a + k]) / 2);

                if (Math.hypot(...facing) < 0.97 || facing[w] < 0.55) continue;

                const share = ((to[s] - from[s]) * size[w] * facing[w]) / Math.hypot(...facing.map((n, k) => n * size[k]));

                if (share >= limit) continue;

                const at = place(line) + Math.floor((from[s] + to[s]) / 2) * stride;

                const known = seen.get(at);

                if (known) {

                    known.lines++;
                    known.sum += share;
                } else seen.set(at, { lines: 1, sum: share });
            }
        }

        for (const [at, { lines, sum }] of seen) if (lines >= SPLIT ** 2 / 4) found.set(at, Math.min(found.get(at) ?? Infinity, sum / lines));
    });

    // A wall goes on in two directions. A thin edge or tip has few thin cells around it.
    const isWall = (at: number) => {

        let around = 0;

        for (let z = -1; z < 2; z++) for (let y = -1; y < 2; y++) for (let x = -1; x < 2; x++) if (found.has(at + x + counts[0] * (y + counts[1] * z))) around++;

        return around > 6;
    };

    return new Map([...found].filter(([at]) => isWall(at)));
}

/** Where the lines along one axis are among the cells: the lowest cell of a line, and its place inside that. */
function columns(counts: Grid['counts'], w: number) {

    const strides = [1, counts[0], counts[0] * counts[1]];

    const u = (w + 1) % 3,
        v = (w + 2) % 3;

    const wide = counts[u] * SPLIT;

    return {
        stride: strides[w],
        place: (line: number) => Math.floor((line % wide) / SPLIT) * strides[u] + Math.floor(line / wide / SPLIT) * strides[v],
        inside: (line: number) => ((line % wide) % SPLIT) * SPLIT ** u + (Math.floor(line / wide) % SPLIT) * SPLIT ** v,
    };
}

type Pairs = ReturnType<typeof createPairs>;

/** Which numbers go with which, each pair kept once. */
function createPairs(count: number) {

    const heads = new Int32Array(count).fill(-1);

    const others: number[] = [],
        next: number[] = [];

    const put = (a: number, b: number) => {

        for (let e = heads[a]; e >= 0; e = next[e]) if (others[e] === b) return;

        next.push(heads[a]);
        heads[a] = others.push(b) - 1;
    };

    return {
        add(a: number, b: number) {

            put(a, b);
            put(b, a);
        },
        each(a: number, visit: (b: number) => void) {

            for (let e = heads[a]; e >= 0; e = next[e]) visit(others[e]);
        },
    };
}
