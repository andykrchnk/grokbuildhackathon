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

/** The two sides of a groove face each other more than this. Parallel walls do it by 1, those of a notch of 60 degrees by a half and those of a square corner by 0. */
const FACING = 0.45;

/** A gap that leaves less than this share of the wall it is cut into makes the part weaker, so it is no groove. */
const LEFT = 0.7;

/** A cut up to this many cells wide is looked at even where the cells leave it open. In a wider one the thin wall left behind it shows by itself. */
const WIDE = 3.5;

/** What is left of a wall behind a cut comes out too stiff when it fills less than this share of a cell. */
const HIDES = 0.9;

/** One of the three axes always meets a wall steeper than this. */
const STEEP = 0.57;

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

    // The number of the group that each lump was last found in. Numbers only go up.
    const groupOf = new Int32Array(lumpOf.length);

    let groups = 0,
        slot = Infinity,
        isShut = false;

    const isNear = (cell: number, node: number[], reach: number) => {

        const at = cells[cell];

        const x = (at % counts[0]) - node[0],
            y = (Math.floor(at / counts[0]) % counts[1]) - node[1],
            z = Math.floor(at / (counts[0] * counts[1])) - node[2];

        return x >= -reach && x < reach && y >= -reach && y < reach && z >= -reach && z < reach;
    };

    /** Puts these lumps into groups that hang together through cells no further away than this, and says how many cells each group would fill. */
    const group = (list: number[], node: number[], reach: number) => {

        const first = groups + 1;

        const sums = new Map<number, number>();

        for (const start of list) {

            if (groupOf[start] >= first) continue;

            groupOf[start] = ++groups;

            const queue = [start];

            let sum = 0;

            while (queue.length) {

                const lump = queue.pop()!;

                sum += volume[lump];

                joined.each(lump, (other) => {

                    if (groupOf[other] === groups || !isNear(cellOf[other], node, reach)) return;

                    groupOf[other] = groups;
                    queue.push(other);
                });
            }

            sums.set(groups, sum);
        }

        return sums;
    };

    const grooves: number[] = [];

    const edge = Math.max(...size);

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

        if (near.length < 2 || group(near, node, 1).size < 2) continue;

        let sides = group(near, node, SHALLOW);

        // A crumb at the skin that lost touch with its part does not make the gap a deep one.
        for (const [id, sum] of sides) if (sum <= 1) sides.delete(id);

        const isDeep = sides.size > 1;

        // The two sides of a groove are known only from here, without its end.
        if (!isDeep) sides = group(near, node, 1);

        const way = findWay(surface, axes, grid, node, (p, q) => {

            const [a, b] = [groupOf[lumpOf[p]], groupOf[lumpOf[q]]];

            return a !== b && sides.has(a) && sides.has(b);
        });

        if (isDeep || (way && wallLeft(surface, axes[way.w], grid, way).share < LEFT)) {

            isShut = true;
            slot = Math.min(slot, way?.width ?? Infinity);
        }
        // The skin of a smooth part goes in and out of the cells too, but it does not face itself there.
        else if (way) grooves.push(...node.map((n, k) => origin[k] + n * size[k]));
    }

    for (const way of narrowWays(surface, axes, grid)) {

        // Only the narrowest one is told.
        if (way.width > slot - TOUCHING) continue;

        const { share, left } = wallLeft(surface, axes[way.w], grid, way);

        // The cells leave a wide cut open. They only miss how much a thin rest of the wall bends behind it.
        if (share >= LEFT || (way.width > edge && !(left > 0 && left < edge * HIDES))) continue;

        isShut = true;
        slot = way.width;
    }

    return { ...(isShut && { slot: Number.isFinite(slot) ? slot : 0 }), grooves: Float64Array.from(grooves) };
}

/** A way across a gap, from the end of stretch `s` on a line along axis `w` to the start of the next one. */
interface Way {
    w: number;
    line: number;
    s: number;
    /** Across the gap at right angles, in mm. */
    width: number;
    /** Whether the line meets the walls steeply. One along them says little about a curved gap. */
    isSteep: boolean;
}

/**
 * Measures the way across the gap behind a stretch. There is none when the walls on both sides do not face each
 * other, as where a line runs along the skin of a smooth part and dips in and out of it.
 */
function measureWay({ flats }: Surface, { from, to, enter, leave }: Stretches, size: Grid['size'], w: number, line: number, s: number): Way | undefined {

    const [a, b] = [leave[s] * 3, enter[s + 1] * 3];

    const facing = -(flats[a] * flats[b] + flats[a + 1] * flats[b + 1] + flats[a + 2] * flats[b + 2]);

    if (facing <= FACING) return undefined;

    const lean = (flats[a + w] - flats[b + w]) / 2;

    // At its round end a gap gets shorter to cross, but it is no narrower for that.
    return { w, line, s, width: ((from[s + 1] - to[s]) * size[w] * lean) / facing, isSteep: lean > STEEP };
}

/** Finds the narrowest way across a gap beside a corner of the cells. */
function findWay(surface: Surface, axes: Stretches[], { size, counts }: Grid, node: number[], isApart: (p: number, q: number) => boolean) {

    let found: Way | undefined;

    axes.forEach(({ starts, from, to, pieces }, w) => {

        const u = (w + 1) % 3,
            v = (w + 2) % 3;

        for (let j = Math.max(0, node[v] - 1) * SPLIT; j < Math.min(counts[v], node[v] + 1) * SPLIT; j++) {

            for (let i = Math.max(0, node[u] - 1) * SPLIT; i < Math.min(counts[u], node[u] + 1) * SPLIT; i++) {

                const line = j * counts[u] * SPLIT + i;

                const last = starts[line + 1] - 1;

                // From the gap that ends behind the low side of these cells to the one that starts before their high side.
                for (let s = Math.max(starts[line], firstAbove(from, starts[line], last + 1, node[w] - 1) - 1); s < last && to[s] < node[w] + 1; s++) {

                    if (!isApart(pieces[s + 1] - 1, pieces[s + 1])) continue;

                    const way = measureWay(surface, axes[w], size, w, line, s);

                    if (way && (!found || (way.isSteep === found.isSteep ? way.width < found.width : way.isSteep))) found = way;
                }
            }
        }
    });

    return found as Way | undefined;
}

/**
 * Ways across gaps that are only a few cells wide, one for every cell. In a wall with one layer of cells the two
 * sides of a cut join inside the cell, so no corner tells of it.
 */
function* narrowWays(surface: Surface, axes: Stretches[], { size, counts }: Grid) {

    for (const [w, stretches] of axes.entries()) {

        const { starts, from, to } = stretches;

        const { place, stride } = columns(counts, w);

        const seen = new Set<number>();

        for (let line = 0; line + 1 < starts.length; line++) {

            for (let s = starts[line]; s + 1 < starts[line + 1]; s++) {

                if (from[s + 1] - to[s] >= WIDE) continue;

                const at = place(line) + Math.floor((to[s] + from[s + 1]) / 2) * stride;

                if (seen.has(at)) continue;

                const way = measureWay(surface, stretches, size, w, line, s);

                if (!way) continue;

                seen.add(at);
                yield way;
            }
        }
    }
}

/** Steps from a line to others beside it, in all directions. */
const STEPS = [
    [1, 0],
    [2, 1],
    [1, 1],
    [1, 2],
    [0, 1],
    [-1, 2],
    [-1, 1],
    [-2, 1],
];

/**
 * How much of a wall is left where the cells close a gap in it, as a share of the wall and in mm. Goes along the gap and
 * straight on through the material at its ends. Load goes around a gap where most is left, so that direction counts.
 */
function wallLeft({ flats }: Surface, { starts, from, to, enter, leave }: Stretches, { size, counts }: Grid, { w, line, s, width }: Way) {

    const u = (w + 1) % 3,
        v = (w + 2) % 3;

    const wide = counts[u] * SPLIT,
        deep = counts[v] * SPLIT;

    // Where a gap gets wider than a cell and than here, the cells leave it open.
    const widest = Math.max(1, from[s + 1] - to[s]) + SAME;

    const lean = (k: number) => flats[leave[s] * 3 + k] - flats[enter[s + 1] * 3 + k];

    const shares = STEPS.map(([du, dv]) => {

        const climb = -(du * lean(u) * size[u] + dv * lean(v) * size[v]) / lean(w) / SPLIT / size[w];

        const longest = ((SHALLOW + 1) * SPLIT) / Math.max(Math.abs(du), dv);

        const stride = Math.hypot(du * size[u], dv * size[v], climb * size[w] * SPLIT) / SPLIT;

        let cut = 1,
            left = 0,
            closed = 0;

        for (const way of [-1, 1]) {

            const before = left;

            let i = line % wide,
                j = Math.floor(line / wide),
                at = (to[s] + from[s + 1]) / 2,
                length = 0;

            while (length <= longest) {

                i += way * du;
                j += way * dv;
                at += way * climb;

                if (i < 0 || j < 0 || i >= wide || j >= deep) break;

                const first = starts[j * wide + i],
                    end = starts[j * wide + i + 1];

                const next = firstAbove(to, first, end, at);

                if (next < end && from[next] <= at) {

                    left++;
                    continue;
                }

                if (next === first || next === end || from[next] - to[next - 1] > widest) break;

                at = (to[next - 1] + from[next]) / 2;
                length++;
            }

            // The rest of a longer gap has corners of its own that tell about it.
            if (length <= longest) cut += length;

            if (left > before) closed++;
        }

        // A bore has material all around it and is no deeper than wide. The cells know how much of them it leaves empty.
        if (closed > 1 && cut * stride < width * 1.5) return { share: 1, left: left * stride };

        return { share: left / (left + cut), left: left * stride };
    });

    return shares.reduce((most, other) => (other.share > most.share ? other : most));
}

/** The first of some rising numbers that is above a value, or the end. */
function firstAbove(list: Float64Array, first: number, end: number, value: number) {

    while (first < end) {

        const middle = (first + end) >> 1;

        if (list[middle] > value) end = middle;
        else first = middle + 1;
    }

    return first;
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

            return Math.abs(facing) < STEEP ? NaN : ((-flats[wall * 3 + across] / facing) * size[across]) / SPLIT / size[w];
        };

        // No wall climbs further than this.
        const reach = (Math.sqrt(1 / STEEP ** 2 - 1) * size[across]) / SPLIT / size[w] + SAME;

        for (let line = 0; line + step + 1 < starts.length; line++) {

            const other = line + step;

            if (step === 1 && !(other % wide)) continue;

            let first = starts[other];

            for (let s = starts[line]; s < starts[line + 1]; s++) {

                while (first < starts[other + 1] && to[first] < from[s] - reach) first++;

                for (let t = first; t < starts[other + 1] && from[t] < to[s] + reach; t++) {

                    const low = Math.max(from[s], from[t]),
                        high = Math.min(to[s], to[t]);

                    const lowest = Math.ceil(low * SPLIT - 0.5),
                        highest = Math.floor(high * SPLIT - 0.5);

                    if (high > low && lowest <= highest) {

                        for (const [layer, k] of [
                            [Math.floor(low), lowest],
                            [Math.ceil(high) - 1, highest],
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

/** Where the lines along one axis are among the cells: the lowest cell of a line, and its place inside that. */
export function columns(counts: Grid['counts'], w: number) {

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
