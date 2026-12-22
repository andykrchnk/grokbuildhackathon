// Normals, feature edges and texture coordinates for CAD meshes. Pure arithmetic on typed
// arrays: a model may carry 300,000 vertices and triangles and changes many times in a run.

export interface Prepared {
    normals: Float32Array;
    /** Per vertex: millimetres from the part's centre with x along its length, then the frame code plus the part's size in the fraction. */
    surface: Float32Array;
    /** Line segments (pairs of points in metres) where faces meet at an angle. */
    edges: Float32Array;
    turned: boolean;
}

const EMPTY = 0xffffffff;

/** Faces closer than this are one smooth surface; a mesh facet turns at most about 10 degrees. */
const SMOOTH = Math.cos((20 * Math.PI) / 180);

/** Two flat faces never blend, so a shallower corner between them is already a real edge. */
const FLAT_CORNER = Math.cos((8 * Math.PI) / 180);

const FLAT = Math.cos((0.4 * Math.PI) / 180);

function tableSize(count: number) {

    return 2 ** Math.ceil(Math.log2(Math.max(16, count * 2)));
}

/** Gives every vertex the first index that has the same position, within a tenth of a micron. */
function weld(positions: Float32Array) {

    const count = positions.length / 3;

    const size = tableSize(count);

    const table = new Uint32Array(size).fill(EMPTY);

    const cells = new Int32Array(positions.length);

    for (let i = 0; i < positions.length; i++) cells[i] = Math.round(positions[i] * 1e7);

    const first = new Uint32Array(count);

    for (let i = 0; i < count; i++) {

        const x = cells[i * 3],
            y = cells[i * 3 + 1],
            z = cells[i * 3 + 2];

        let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;

        slot = (slot ^ (slot >>> 15)) & (size - 1);

        for (;;) {

            const other = table[slot];

            if (other === EMPTY) {

                table[slot] = i;
                first[i] = i;
                break;
            }

            if (cells[other * 3] === x && cells[other * 3 + 1] === y && cells[other * 3 + 2] === z) {

                first[i] = other;
                break;
            }

            slot = (slot + 1) & (size - 1);
        }
    }

    return first;
}

/** The CAD face of every vertex: the mesher shares vertices inside a face and never across faces. */
function findFaces(count: number, index: Uint32Array) {

    const parent = new Uint32Array(count);

    for (let i = 0; i < count; i++) parent[i] = i;

    const root = (i: number) => {

        while (parent[i] !== i) {

            parent[i] = parent[parent[i]];
            i = parent[i];
        }

        return i;
    };

    for (let t = 0; t < index.length; t += 3) {

        const a = root(index[t]);

        parent[root(index[t + 1])] = a;
        parent[root(index[t + 2])] = a;
    }

    for (let i = 0; i < count; i++) parent[i] = root(i);

    return parent;
}

function corner(ux: number, uy: number, uz: number, vx: number, vy: number, vz: number) {

    const length = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);

    return length > 0 ? Math.acos(Math.min(1, Math.max(-1, (ux * vx + uy * vy + uz * vz) / length))) : 0;
}

function triangles(positions: Float32Array, index: Uint32Array) {

    const count = index.length / 3;

    const normals = new Float32Array(index.length);

    const areas = new Float32Array(count);

    const angles = new Float32Array(index.length);

    for (let t = 0; t < index.length; t += 3) {

        const a = index[t] * 3,
            b = index[t + 1] * 3,
            c = index[t + 2] * 3;

        const ux = positions[b] - positions[a],
            uy = positions[b + 1] - positions[a + 1],
            uz = positions[b + 2] - positions[a + 2];

        const vx = positions[c] - positions[a],
            vy = positions[c + 1] - positions[a + 1],
            vz = positions[c + 2] - positions[a + 2];

        const nx = uy * vz - uz * vy,
            ny = uz * vx - ux * vz,
            nz = ux * vy - uy * vx;

        const length = Math.hypot(nx, ny, nz);

        areas[t / 3] = length / 2;

        if (length === 0) continue;
        normals[t] = nx / length;
        normals[t + 1] = ny / length;
        normals[t + 2] = nz / length;
        angles[t] = corner(ux, uy, uz, vx, vy, vz);
        angles[t + 1] = corner(-ux, -uy, -uz, vx - ux, vy - uy, vz - uz);
        angles[t + 2] = Math.PI - angles[t] - angles[t + 1];
    }

    return { normals, areas, angles };
}

/** One normal per CAD face for flat faces; NaN in x marks a curved one. */
function flatFaces(face: Uint32Array, index: Uint32Array, normals: Float32Array, areas: Float32Array) {

    const largest = new Float32Array(face.length);

    const flat = new Float32Array(face.length * 3);

    for (let t = 0; t < areas.length; t++) {

        const f = face[index[t * 3]];

        if (areas[t] <= largest[f]) continue;
        largest[f] = areas[t];
        flat.set(normals.subarray(t * 3, t * 3 + 3), f * 3);
    }

    for (let t = 0; t < areas.length; t++) {

        const f = face[index[t * 3]];

        // Slivers have unreliable normals and no visible area.
        if (areas[t] < largest[f] * 1e-4) continue;

        if (flat[f * 3] * normals[t * 3] + flat[f * 3 + 1] * normals[t * 3 + 1] + flat[f * 3 + 2] * normals[t * 3 + 2] < FLAT) flat[f * 3] = NaN;
    }

    return flat;
}

/**
 * Smooth over curved faces and exact on flat ones. Corner angles weigh the triangles, so the
 * diagonals of a cylinder's quads leave no zigzag in a reflection, and a fillet takes over the
 * normal of the flat face it runs into instead of bending it.
 */
function shade(positions: Float32Array, index: Uint32Array, first: Uint32Array, face: Uint32Array, flat: Float32Array, normals: Float32Array, angles: Float32Array) {

    const count = positions.length / 3;

    const sums = new Float32Array(count * 3);

    for (let i = 0; i < index.length; i++) {

        const v = index[i] * 3,
            t = i - (i % 3);

        sums[v] += normals[t] * angles[i];
        sums[v + 1] += normals[t + 1] * angles[i];
        sums[v + 2] += normals[t + 2] * angles[i];
    }

    // Vertices at the same point form a ring through `next`.
    const next = new Uint32Array(count);

    for (let i = 0; i < count; i++) next[i] = i;

    for (let i = 0; i < count; i++) {

        if (first[i] === i) continue;
        next[i] = next[first[i]];
        next[first[i]] = i;
    }

    const result = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {

        const f = face[i] * 3;

        if (!Number.isNaN(flat[f])) {

            result.set(flat.subarray(f, f + 3), i * 3);
            continue;
        }

        const length = Math.hypot(sums[i * 3], sums[i * 3 + 1], sums[i * 3 + 2]) || 1;

        const x = sums[i * 3] / length,
            y = sums[i * 3 + 1] / length,
            z = sums[i * 3 + 2] / length;

        let nx = sums[i * 3],
            ny = sums[i * 3 + 1],
            nz = sums[i * 3 + 2],
            best = SMOOTH;

        for (let j = next[i]; j !== i; j = next[j]) {

            const g = face[j] * 3;

            if (!Number.isNaN(flat[g])) {

                const dot = flat[g] * x + flat[g + 1] * y + flat[g + 2] * z;

                if (dot <= best) continue;

                // `best` above every curved neighbour's limit ends the averaging.
                best = dot;
                nx = flat[g];
                ny = flat[g + 1];
                nz = flat[g + 2];
            } else if (best === SMOOTH) {

                const other = Math.hypot(sums[j * 3], sums[j * 3 + 1], sums[j * 3 + 2]) || 1;

                if ((sums[j * 3] * x + sums[j * 3 + 1] * y + sums[j * 3 + 2] * z) / other <= SMOOTH) continue;
                nx += sums[j * 3];
                ny += sums[j * 3 + 1];
                nz += sums[j * 3 + 2];
            }
        }

        const total = Math.hypot(nx, ny, nz) || 1;

        result[i * 3] = nx / total;
        result[i * 3 + 1] = ny / total;
        result[i * 3 + 2] = nz / total;
    }

    return result;
}

/** A hash from an unordered pair of indices to the first triangle side that uses it. */
function pairs(count: number) {

    const size = tableSize(count);

    const low = new Uint32Array(size),
        high = new Uint32Array(size),
        value = new Int32Array(size).fill(-1);

    return (a: number, b: number) => {

        const lo = Math.min(a, b),
            hi = Math.max(a, b);

        let slot = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) >>> 0;

        slot = (slot ^ (slot >>> 15)) & (size - 1);

        while (value[slot] !== -1 && (low[slot] !== lo || high[slot] !== hi)) slot = (slot + 1) & (size - 1);
        low[slot] = lo;
        high[slot] = hi;

        return { slot, value };
    };
}

/** The outlines a CAD tool draws: borders between faces that meet at a visible angle. */
function outline(positions: Float32Array, index: Uint32Array, first: Uint32Array, face: Uint32Array, flat: Float32Array, normals: Float32Array) {

    // A side used once inside its own face lies on that face's border.
    const inside = pairs(index.length);

    const uses = new Uint8Array(index.length);

    const seen = new Int32Array(index.length).fill(-1);

    const side = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);

    for (let i = 0; i < index.length; i++) {

        const { slot, value } = inside(index[i], index[side(i)]);

        if (value[slot] === -1) value[slot] = i;
        else seen[i] = value[slot];
        uses[value[slot]]++;
    }

    const across = pairs(index.length);

    const lines: number[] = [];

    for (let i = 0; i < index.length; i++) {

        if (seen[i] !== -1 || uses[i] !== 1) continue;

        const a = first[index[i]],
            b = first[index[side(i)]];

        if (a === b) continue;

        const { slot, value } = across(a, b);

        if (value[slot] === -1) {

            value[slot] = i;
            continue;
        }

        const s = i - (i % 3),
            t = value[slot] - (value[slot] % 3);

        const bothFlat = !Number.isNaN(flat[face[index[s]] * 3]) && !Number.isNaN(flat[face[index[t]] * 3]);

        if (normals[s] * normals[t] + normals[s + 1] * normals[t + 1] + normals[s + 2] * normals[t + 2] > (bothFlat ? FLAT_CORNER : SMOOTH)) continue;
        lines.push(positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2], positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]);
    }

    return new Float32Array(lines);
}

interface Frame {
    /** Object axis that runs along the part, or through a turned one. */
    along: number;
    /** Object axis a printer would stack layers on, and the normal of a plate. */
    up: number;
    turned: boolean;
}

/** Finds the axis of turned parts (shafts, wheels, gears) and the length and thickness of the rest. */
function orient(positions: Float32Array, index: Uint32Array, normals: Float32Array, areas: Float32Array, size: number[], centre: number[]): Frame {

    const order = [0, 1, 2].sort((a, b) => size[b] - size[a]);

    // A gear is no surface of revolution, but unlike a square plate it reaches its full radius all around.
    const reaches = (u: number, v: number) => {

        const sectors = new Float32Array(24);

        for (let i = 0; i < positions.length; i += 3) {

            const x = positions[i + u] - centre[u],
                y = positions[i + v] - centre[v];

            const sector = Math.min(23, Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * 24));

            sectors[sector] = Math.max(sectors[sector], Math.hypot(x, y));
        }

        return Math.min(...sectors) > 0.9 * Math.max(...sectors);
    };

    for (const axis of order.toReversed()) {

        const u = (axis + 1) % 3,
            v = (axis + 2) % 3;

        if (Math.abs(size[u] - size[v]) > 0.04 * Math.max(size[u], size[v])) continue;

        let round = 0,
            capped = 0,
            total = 0;

        for (let t = 0; t < areas.length; t++) {

            const n = t * 3;

            const along = Math.abs(normals[n + axis]);

            total += areas[t];

            if (along > 0.99) {

                capped += areas[t];
                continue;
            }

            const px = (positions[index[n] * 3 + u] + positions[index[n + 1] * 3 + u] + positions[index[n + 2] * 3 + u]) / 3 - centre[u],
                py = (positions[index[n] * 3 + v] + positions[index[n + 1] * 3 + v] + positions[index[n + 2] * 3 + v]) / 3 - centre[v];

            const radial = Math.abs(normals[n + u] * px + normals[n + v] * py) / (Math.hypot(px, py) * Math.hypot(normals[n + u], normals[n + v]) || 1);

            if (radial > 0.985) round += areas[t];
        }

        if (round < 0.05 * total || round + capped < 0.4 * total) continue;

        if ((round + capped > 0.72 * total && round > 0.12 * total) || reaches(u, v)) return { along: axis, up: axis, turned: true };
    }

    const [along, , thin] = order;

    // Printed on its flat side when it has one, otherwise standing as it was drawn.
    return { along, up: size[thin] < 0.5 * size[order[1]] ? thin : along === 1 ? thin : 1, turned: false };
}

/** Prepares one mesh. `positions` are metres in the part's own frame. */
export function prepareMesh(positions: Float32Array, index: Uint32Array): Prepared {

    const min = [Infinity, Infinity, Infinity],
        max = [-Infinity, -Infinity, -Infinity];

    for (let i = 0; i < positions.length; i++) {

        const axis = i % 3;

        if (positions[i] < min[axis]) min[axis] = positions[i];

        if (positions[i] > max[axis]) max[axis] = positions[i];
    }

    const centre = min.map((value, axis) => (value + max[axis]) / 2);

    const { normals, areas, angles } = triangles(positions, index);

    const first = weld(positions);

    const face = findFaces(positions.length / 3, index);

    const flat = flatFaces(face, index, normals, areas);

    const size = max.map((value, axis) => value - min[axis]);

    const frame = orient(positions, index, normals, areas, size, centre);

    const surface = new Float32Array((positions.length / 3) * 4);

    // The shader reads the axes from the whole number and the diagonal in millimetres from the rest.
    const octaves = Math.log2(Math.max(1e-3, Math.hypot(...size) * 1000)) + 8;

    const code = frame.along + 3 * ((frame.up - frame.along + 3) % 3) + (frame.turned ? 9 : 0) + Math.min(0.999, Math.max(0, octaves / 32));

    for (let i = 0; i < positions.length / 3; i++) {

        for (let axis = 0; axis < 3; axis++) {

            const own = (frame.along + axis) % 3;

            surface[i * 4 + axis] = (positions[i * 3 + own] - centre[own]) * 1000;
        }

        surface[i * 4 + 3] = code;
    }

    return {
        normals: shade(positions, index, first, face, flat, normals, angles),
        surface,
        edges: outline(positions, index, first, face, flat, normals),
        turned: frame.turned,
    };
}

/** A key for a mesh's content, so equal parts and unchanged parts of a new version share one geometry. */
export function meshKey(positions: Float32Array, index: Uint32Array) {

    let a = 0x811c9dc5,
        b = 0x9e3779b9;

    for (const words of [new Uint32Array(positions.buffer, positions.byteOffset, positions.length), index]) {

        for (let i = 0; i < words.length; i++) {

            a = Math.imul(a ^ words[i], 0x01000193);
            b = Math.imul(b ^ (words[i] + i), 0x85ebca6b);
            b ^= b >>> 13;
        }
    }

    return [positions.length, index.length, a >>> 0, b >>> 0].join(':');
}
