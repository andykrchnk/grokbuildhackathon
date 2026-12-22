import { cornerNormals, type FlatMesh } from './mesh.ts';

/** Bounding volume hierarchy over one mesh, in part space and millimetres. */
export interface Tree {
    /** min and max corner per node; the root is node 0 and a left child follows its parent. */
    boxes: Float64Array;
    /** Second child of an inner node, 0 for a leaf. */
    right: Uint32Array;
    /** Triangle range of a leaf. */
    first: Uint32Array;
    count: Uint32Array;
    /** Corner coordinates per triangle, sorted so that every leaf is a consecutive run. */
    triangles: Float64Array;
    normals: Float64Array;
    closed: boolean;
    /** One point of every connected surface. */
    seeds: Float64Array;
}

const LEAF_SIZE = 4;

export function buildTree(mesh: FlatMesh): Tree {

    const { points, faces, closed } = mesh;

    const count = faces.length / 3;

    const smooth = cornerNormals(mesh);

    const centres = new Float64Array(count * 3);

    for (let t = 0; t < count; t++)
        for (let k = 0; k < 3; k++) centres[t * 3 + k] = points[faces[t * 3] * 3 + k] + points[faces[t * 3 + 1] * 3 + k] + points[faces[t * 3 + 2] * 3 + k];

    const order = Uint32Array.from({ length: count }, (_, t) => t);

    const nodes = Math.max(1, count * 2);

    const boxes = new Float64Array(nodes * 6),
        right = new Uint32Array(nodes),
        first = new Uint32Array(nodes),
        size = new Uint32Array(nodes);

    let used = 0;

    function split(from: number, to: number): number {

        const node = used++,
            at = node * 6;

        for (let k = 0; k < 3; k++) {

            boxes[at + k] = Infinity;
            boxes[at + 3 + k] = -Infinity;
        }

        const low = [Infinity, Infinity, Infinity],
            high = [-Infinity, -Infinity, -Infinity];

        for (let i = from; i < to; i++) {

            const t = order[i];

            for (let k = 0; k < 3; k++) {

                const centre = centres[t * 3 + k];

                if (centre < low[k]) low[k] = centre;

                if (centre > high[k]) high[k] = centre;

                for (let c = 0; c < 3; c++) {

                    const value = points[faces[t * 3 + c] * 3 + k] * 1000;

                    if (value < boxes[at + k]) boxes[at + k] = value;

                    if (value > boxes[at + 3 + k]) boxes[at + 3 + k] = value;
                }
            }
        }

        if (to - from <= LEAF_SIZE) {

            first[node] = from;
            size[node] = to - from;

            return node;
        }

        const spans = low.map((value, k) => high[k] - value);

        const axis = spans.indexOf(Math.max(...spans));

        // Halving by count keeps the depth logarithmic even when every centre coincides.
        const range = order.subarray(from, to);

        range.sort((a, b) => centres[a * 3 + axis] - centres[b * 3 + axis]);

        const middle = (from + to) >> 1;

        split(from, middle);
        right[node] = split(middle, to);

        return node;
    }

    split(0, count);

    const triangles = new Float64Array(count * 9),
        normals = new Float64Array(count * 9);

    order.forEach((t, i) => {

        for (let c = 0; c < 3; c++)
            for (let k = 0; k < 3; k++) {

                triangles[i * 9 + c * 3 + k] = points[faces[t * 3 + c] * 3 + k] * 1000;
                normals[i * 9 + c * 3 + k] = smooth[(t * 3 + c) * 3 + k];
            }
    });

    return { boxes: boxes.slice(0, used * 6), right, first, count: size, triangles, normals, closed, seeds: surfaceSeeds(mesh) };
}

// CAD faces repeat the vertices on their rims, so coincident points count as one.
function surfaceSeeds({ points, faces }: FlatMesh) {

    const ids = new Map<string, number>();

    const parents = new Uint32Array(points.length / 3);

    for (let i = 0; i < parents.length; i++) {

        const name = Math.round(points[i * 3] * 1e7) + ',' + Math.round(points[i * 3 + 1] * 1e7) + ',' + Math.round(points[i * 3 + 2] * 1e7);

        const known = ids.get(name);

        if (known === undefined) ids.set(name, i);
        parents[i] = known ?? i;
    }

    function root(i: number) {

        while (parents[i] !== i) {

            parents[i] = parents[parents[i]];
            i = parents[i];
        }

        return i;
    }

    for (let i = 0; i < faces.length; i += 3) {

        const a = root(faces[i]);

        parents[root(faces[i + 1])] = a;
        parents[root(faces[i + 2])] = a;
    }

    const seeds: number[] = [];

    const seen = new Set<number>();

    for (const vertex of faces) {

        const top = root(vertex);

        if (seen.has(top)) continue;
        seen.add(top);
        seeds.push(points[vertex * 3] * 1000, points[vertex * 3 + 1] * 1000, points[vertex * 3 + 2] * 1000);
    }

    return Float64Array.from(seeds);
}

/** Closest point on a surface, with the weights of the triangle corners at that point. */
export interface Nearest {
    /** Squared distance. */
    squared: number;
    triangle: number;
    x: number;
    y: number;
    z: number;
    u: number;
    v: number;
    w: number;
}

export const newNearest = (): Nearest => ({ squared: Infinity, triangle: -1, x: 0, y: 0, z: 0, u: 1, v: 0, w: 0 });

/** Improves best with one triangle of m that starts at offset o (Ericson, Real-Time Collision Detection 5.1.5). */
export function nearestOnTriangle(m: Float64Array, o: number, px: number, py: number, pz: number, best: Nearest) {

    const ax = m[o],
        ay = m[o + 1],
        az = m[o + 2];

    const abx = m[o + 3] - ax,
        aby = m[o + 4] - ay,
        abz = m[o + 5] - az;

    const acx = m[o + 6] - ax,
        acy = m[o + 7] - ay,
        acz = m[o + 8] - az;

    const apx = px - ax,
        apy = py - ay,
        apz = pz - az;

    const d1 = abx * apx + aby * apy + abz * apz,
        d2 = acx * apx + acy * apy + acz * apz;

    let v = 0,
        w = 0;

    if (d1 > 0 || d2 > 0) {

        const bb = abx * abx + aby * aby + abz * abz,
            cc = acx * acx + acy * acy + acz * acz,
            bc = abx * acx + aby * acy + abz * acz;

        const d3 = d1 - bb,
            d4 = d2 - bc,
            d5 = d1 - bc,
            d6 = d2 - cc;

        const vc = d1 * d4 - d3 * d2,
            vb = d5 * d2 - d1 * d6,
            va = d3 * d6 - d5 * d4;

        if (d3 >= 0 && d4 <= d3) v = 1;
        else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = bb > 0 ? d1 / bb : 0;
        else if (d6 >= 0 && d5 <= d6) w = 1;
        else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = cc > 0 ? d2 / cc : 0;
        else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {

            const span = d4 - d3 + (d5 - d6);

            w = span > 0 ? (d4 - d3) / span : 0;
            v = 1 - w;
        } else {

            const total = va + vb + vc;

            v = vb / total;
            w = vc / total;
        }
    }

    const x = ax + abx * v + acx * w,
        y = ay + aby * v + acy * w,
        z = az + abz * v + acz * w;

    const squared = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;

    // Also skips the NaN of a triangle without an area.
    if (!(squared < best.squared)) return;
    best.squared = squared;
    best.triangle = o / 9;
    best.x = x;
    best.y = y;
    best.z = z;
    best.u = 1 - v - w;
    best.v = v;
    best.w = w;
}

const stack = new Uint32Array(256);

const bounds = new Float64Array(256);

function squaredToBox(boxes: Float64Array, node: number, x: number, y: number, z: number) {

    const o = node * 6;

    const dx = Math.max(boxes[o] - x, 0, x - boxes[o + 3]),
        dy = Math.max(boxes[o + 1] - y, 0, y - boxes[o + 4]),
        dz = Math.max(boxes[o + 2] - z, 0, z - boxes[o + 5]);

    return dx * dx + dy * dy + dz * dz;
}

/** Closest surface point. Stops as soon as anything within stopAt turns up. */
export function nearestPoint({ boxes, right, first, count, triangles }: Tree, x: number, y: number, z: number, best: Nearest, stopAt = 0) {

    const enough = stopAt * stopAt;

    let depth = 1;

    stack[0] = 0;
    bounds[0] = 0;

    while (depth) {

        const node = stack[--depth];

        if (bounds[depth] >= best.squared) continue;

        if (!right[node]) {

            for (let i = first[node], end = i + count[node]; i < end; i++) nearestOnTriangle(triangles, i * 9, x, y, z, best);

            if (best.squared <= enough) return;

            continue;
        }

        const a = node + 1,
            b = right[node];

        const da = squaredToBox(boxes, a, x, y, z),
            db = squaredToBox(boxes, b, x, y, z);

        // The nearer child goes on top of the stack.
        const near = da < db;

        stack[depth] = near ? b : a;
        bounds[depth++] = near ? db : da;
        stack[depth] = near ? a : b;
        bounds[depth++] = near ? da : db;
    }
}

/** Fractions along the segment from o over d at which it crosses the surface. */
export function crossings({ boxes, right, first, count, triangles }: Tree, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, found: number[]) {

    found.length = 0;

    let depth = 1;

    stack[0] = 0;

    while (depth) {

        const node = stack[--depth],
            at = node * 6;

        let near = 0,
            far = 1;

        for (let k = 0; k < 3; k++) {

            const origin = k === 0 ? ox : k === 1 ? oy : oz,
                step = k === 0 ? dx : k === 1 ? dy : dz;

            const low = boxes[at + k] - origin,
                high = boxes[at + 3 + k] - origin;

            if (Math.abs(step) < 1e-12) {

                if (low > 0 || high < 0) far = -1;

                continue;
            }

            near = Math.max(near, Math.min(low / step, high / step));
            far = Math.min(far, Math.max(low / step, high / step));
        }

        if (near > far + 1e-9) continue;

        if (right[node]) {

            stack[depth++] = node + 1;
            stack[depth++] = right[node];

            continue;
        }

        for (let i = first[node] * 9, end = i + count[node] * 9; i < end; i += 9) {

            const t = crossTriangle(triangles, i, ox, oy, oz, dx, dy, dz);

            if (t >= 0) found.push(t);
        }
    }

    return found;
}

/** Fraction along the segment where it passes through one triangle, or -1. */
export function crossTriangle(m: Float64Array, o: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {

    const ux = m[o + 3] - m[o],
        uy = m[o + 4] - m[o + 1],
        uz = m[o + 5] - m[o + 2];

    const vx = m[o + 6] - m[o],
        vy = m[o + 7] - m[o + 1],
        vz = m[o + 8] - m[o + 2];

    const px = dy * vz - dz * vy,
        py = dz * vx - dx * vz,
        pz = dx * vy - dy * vx;

    const det = ux * px + uy * py + uz * pz;

    if (Math.abs(det) < 1e-14) return -1;

    const sx = ox - m[o],
        sy = oy - m[o + 1],
        sz = oz - m[o + 2];

    const a = (sx * px + sy * py + sz * pz) / det;

    if (a < 0 || a > 1) return -1;

    const qx = sy * uz - sz * uy,
        qy = sz * ux - sx * uz,
        qz = sx * uy - sy * ux;

    const b = (dx * qx + dy * qy + dz * qz) / det;

    if (b < 0 || a + b > 1) return -1;

    const t = (vx * qx + vy * qy + vz * qz) / det;

    return t >= 0 && t <= 1 ? t : -1;
}

// Skewed so that a ray is unlikely to run along a wall or hit an edge exactly.
const rays = [
    [0.5713, 0.3761, 0.7294],
    [-0.4157, 0.8213, -0.3906],
    [0.2917, -0.6121, -0.735],
];

const hits: number[] = [];

/** Whether a point lies in the material. An odd number of crossings means inside; two of three rays decide. */
export function isInside(tree: Tree, x: number, y: number, z: number) {

    if (!tree.closed || squaredToBox(tree.boxes, 0, x, y, z) > 0) return false;

    const reach = 4 * Math.hypot(tree.boxes[3] - tree.boxes[0], tree.boxes[4] - tree.boxes[1], tree.boxes[5] - tree.boxes[2]);

    const odd = ([dx, dy, dz]: number[]) => crossings(tree, x, y, z, dx * reach, dy * reach, dz * reach, hits).length % 2 === 1;

    const one = odd(rays[0]);

    return one === odd(rays[1]) ? one : odd(rays[2]);
}
