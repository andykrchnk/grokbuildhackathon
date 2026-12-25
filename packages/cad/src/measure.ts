import { DesignFormatError, type CompiledDesign, type DesignPreview, type MeshData, type Transform } from '@repo/types';

import { buildTree, crossings, crossTriangle, isInside, nearestOnTriangle, nearestPoint, newNearest, type Nearest, type Tree } from './bvh.ts';
import { createCheck, type Check } from './deadline.ts';
import { flatten } from './mesh.ts';

type Model = CompiledDesign | DesignPreview;

type Pose = Record<string, Transform>;

export interface PartDistance {
    /** Shortest distance between the surfaces, 0 for overlapping parts. */
    distanceMm: number;
    /** The solids share volume. Touching within 0.01 mm does not count. */
    overlap: boolean;
    /** How far the deepest surface point of one part lies inside the other. */
    depthMm?: number;
    /** The closest points in world mm, or the deepest point and the nearest way out. */
    pointA: number[];
    pointB: number[];
}

export interface Clearance {
    parts: [string, string];
    /** Joint that connects the pair, where contact or a small gap is expected. */
    joint?: string;
    distanceMm: number;
    overlap: boolean;
    depthMm?: number;
    /** Which pose had this worst value, counted from 1 like the cells of a rendered sheet. */
    atPose?: number;
}

export interface ClearanceOptions {
    /** Report pairs closer than this. Default 1. */
    limitMm?: number;
    /** Only pairs that include one of these parts. */
    parts?: string[];
    /** Leaves out pairs that a joint connects. */
    unjointed?: boolean;
    /** World transforms by part ID. The worst value over all poses is reported. */
    poses?: Pose[];
    /** Gives up after this many milliseconds. Default 2000. */
    maxMs?: number;
}

/** Rotation rows and translation in mm that take part B's coordinates into part A's. */
type Relative = Float64Array;

const TOUCHING_MM = 0.01;

const MAX_PAIRS = 40;

/** Nobody else is answered while this thread measures. Large but ordinary designs take a tenth of this. */
const MAX_MS = 2000;

/** Asking for the time costs as much as a step of the search, so it is asked once in this many steps. */
const STEPS_PER_LOOK = 1024;

const trees = new WeakMap<MeshData, Tree>();

function treeOf(mesh: MeshData) {

    let tree = trees.get(mesh);

    if (!tree) {

        tree = buildTree(flatten(mesh));
        trees.set(mesh, tree);
    }

    return tree;
}

/** Rotation rows and position in mm. */
function toMatrix({ position, rotation: { x, y, z, w } }: Transform): Relative {

    return Float64Array.of(
        1 - 2 * (y * y + z * z),
        2 * (x * y - z * w),
        2 * (x * z + y * w),
        position.x * 1000,
        2 * (x * y + z * w),
        1 - 2 * (x * x + z * z),
        2 * (y * z - x * w),
        position.y * 1000,
        2 * (x * z - y * w),
        2 * (y * z + x * w),
        1 - 2 * (x * x + y * y),
        position.z * 1000,
    );
}

/** The inverse of a, then b. */
function relate(a: Relative, b: Relative): Relative {

    const m = new Float64Array(12);

    for (let row = 0; row < 3; row++)
        for (let column = 0; column < 4; column++)
            for (let k = 0; k < 3; k++) m[row * 4 + column] += a[k * 4 + row] * (column === 3 ? b[k * 4 + 3] - a[k * 4 + 3] : b[k * 4 + column]);

    return m;
}

const apply = (m: Relative, x: number, y: number, z: number) => [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
];

/** Axis-aligned box around a node of a tree after a transform: min and max corner. */
function movedBox({ boxes }: Tree, node: number, m: Relative, target: Float64Array) {

    const o = node * 6;

    const cx = (boxes[o] + boxes[o + 3]) / 2,
        cy = (boxes[o + 1] + boxes[o + 4]) / 2,
        cz = (boxes[o + 2] + boxes[o + 5]) / 2;

    const hx = boxes[o + 3] - cx,
        hy = boxes[o + 4] - cy,
        hz = boxes[o + 5] - cz;

    for (let k = 0; k < 3; k++) {

        const a = m[k * 4],
            b = m[k * 4 + 1],
            c = m[k * 4 + 2];

        const centre = a * cx + b * cy + c * cz + m[k * 4 + 3];

        const half = Math.abs(a) * hx + Math.abs(b) * hy + Math.abs(c) * hz;

        target[k] = centre - half;
        target[k + 3] = centre + half;
    }
}

function squaredBetweenBoxes(a: Float64Array, o: number, b: Float64Array) {

    const dx = Math.max(a[o] - b[3], 0, b[0] - a[o + 3]),
        dy = Math.max(a[o + 1] - b[4], 0, b[1] - a[o + 4]),
        dz = Math.max(a[o + 2] - b[5], 0, b[2] - a[o + 5]);

    return dx * dx + dy * dy + dz * dz;
}

// CAD meshes cut across round faces with flat triangles. The corner normals tell how far the
// true surface bulges, which is what separates a 0.2 mm bearing gap from the facets around it.
function onTrueSurface({ triangles, normals }: Tree, { triangle, x, y, z, u, v, w }: Nearest): [number, number, number] {

    const point: [number, number, number] = [x, y, z];

    const weights = [u, v, w];

    for (let c = 0; c < 3; c++) {

        const o = triangle * 9 + c * 3;

        const off = (x - triangles[o]) * normals[o] + (y - triangles[o + 1]) * normals[o + 1] + (z - triangles[o + 2]) * normals[o + 2];

        for (let k = 0; k < 3; k++) point[k] -= 0.5 * weights[c] * off * normals[o + k];
    }

    return point;
}

interface Contact {
    distance: number;
    /** Both points in the coordinates of part A. */
    a: number[];
    b: number[];
}

/** Closest pair of surface points, or null when the surfaces are farther apart than limit. */
function separation(a: Tree, b: Tree, m: Relative, limit: number, check: Check): Contact | null {

    let best = limit * limit;

    let steps = 0;

    let found: { a: Nearest; b: Nearest } | undefined;

    const triangle = new Float64Array(9),
        box = new Float64Array(6),
        near = newNearest();

    // A vertex of one triangle against the face of the other.
    function vertexFace(m9: Float64Array, o: number, faceIndex: number, vertex: Float64Array, v: number, vertexTriangle: number, corner: number, vertexOnA: boolean) {

        near.squared = best;
        near.triangle = -1;
        nearestOnTriangle(m9, o, vertex[v], vertex[v + 1], vertex[v + 2], near);

        if (near.triangle < 0) return;
        best = near.squared;

        const face = { ...near, triangle: faceIndex };

        const point = {
            squared: best,
            triangle: vertexTriangle,
            x: vertex[v],
            y: vertex[v + 1],
            z: vertex[v + 2],
            u: corner === 0 ? 1 : 0,
            v: corner === 1 ? 1 : 0,
            w: corner === 2 ? 1 : 0,
        };

        found = vertexOnA ? { a: point, b: face } : { a: face, b: point };
    }

    function weightsAlong(corner: number, s: number) {

        const weights = [0, 0, 0];

        weights[corner] = 1 - s;
        weights[(corner + 1) % 3] = s;

        return { u: weights[0], v: weights[1], w: weights[2] };
    }

    function edgeEdge(oa: number, i: number, tb: number, j: number) {

        const pa = oa + i * 3,
            qa = oa + ((i + 1) % 3) * 3,
            pb = j * 3,
            qb = ((j + 1) % 3) * 3;

        const m9 = a.triangles;

        const ux = m9[qa] - m9[pa],
            uy = m9[qa + 1] - m9[pa + 1],
            uz = m9[qa + 2] - m9[pa + 2];

        const vx = triangle[qb] - triangle[pb],
            vy = triangle[qb + 1] - triangle[pb + 1],
            vz = triangle[qb + 2] - triangle[pb + 2];

        const rx = m9[pa] - triangle[pb],
            ry = m9[pa + 1] - triangle[pb + 1],
            rz = m9[pa + 2] - triangle[pb + 2];

        const uu = ux * ux + uy * uy + uz * uz,
            vv = vx * vx + vy * vy + vz * vz,
            uv = ux * vx + uy * vy + uz * vz,
            ur = ux * rx + uy * ry + uz * rz,
            vr = vx * rx + vy * ry + vz * rz;

        const denominator = uu * vv - uv * uv;

        // End points are covered by the vertex tests, so only proper crossings matter here.
        if (denominator <= 1e-12 * uu * vv) return;

        const s = (uv * vr - vv * ur) / denominator,
            t = (uu * vr - uv * ur) / denominator;

        if (s <= 0 || s >= 1 || t <= 0 || t >= 1) return;

        const dx = rx + ux * s - vx * t,
            dy = ry + uy * s - vy * t,
            dz = rz + uz * s - vz * t;

        const squared = dx * dx + dy * dy + dz * dz;

        if (squared >= best) return;
        best = squared;
        found = {
            a: { squared, triangle: oa / 9, x: m9[pa] + ux * s, y: m9[pa + 1] + uy * s, z: m9[pa + 2] + uz * s, ...weightsAlong(i, s) },
            b: { squared, triangle: tb, x: triangle[pb] + vx * t, y: triangle[pb + 1] + vy * t, z: triangle[pb + 2] + vz * t, ...weightsAlong(j, t) },
        };
    }

    // An edge that runs through the other face means the surfaces cross.
    function pierces(m9: Float64Array, o: number, other: Float64Array, p: number) {

        for (let i = 0; i < 3; i++) {

            const from = o + i * 3,
                to = o + ((i + 1) % 3) * 3;

            const t = crossTriangle(other, p, m9[from], m9[from + 1], m9[from + 2], m9[to] - m9[from], m9[to + 1] - m9[from + 1], m9[to + 2] - m9[from + 2]);

            if (t >= 0) return [m9[from] + (m9[to] - m9[from]) * t, m9[from + 1] + (m9[to + 1] - m9[from + 1]) * t, m9[from + 2] + (m9[to + 2] - m9[from + 2]) * t];
        }

        return undefined;
    }

    function leafPair(na: number, nb: number) {

        for (let tb = b.first[nb], endB = tb + b.count[nb]; tb < endB; tb++) {

            for (let c = 0; c < 9; c += 3) {

                const o = tb * 9 + c;

                triangle.set(apply(m, b.triangles[o], b.triangles[o + 1], b.triangles[o + 2]), c);
            }

            for (let k = 0; k < 3; k++) {

                box[k] = Math.min(triangle[k], triangle[k + 3], triangle[k + 6]);
                box[k + 3] = Math.max(triangle[k], triangle[k + 3], triangle[k + 6]);
            }

            for (let ta = a.first[na], endA = ta + a.count[na]; ta < endA; ta++) {

                const o = ta * 9,
                    t = a.triangles;

                let gap = 0;

                for (let k = 0; k < 3; k++) {

                    const low = Math.min(t[o + k], t[o + k + 3], t[o + k + 6]),
                        high = Math.max(t[o + k], t[o + k + 3], t[o + k + 6]);

                    gap += Math.max(low - box[k + 3], 0, box[k] - high) ** 2;
                }

                if (gap >= best) continue;

                if (gap === 0) {

                    const point = pierces(t, o, triangle, 0) ?? pierces(triangle, 0, t, o);

                    if (point) {

                        const [x, y, z] = point;

                        best = 0;
                        found = { a: { squared: 0, triangle: ta, x, y, z, u: 1, v: 0, w: 0 }, b: { squared: 0, triangle: tb, x, y, z, u: 1, v: 0, w: 0 } };

                        return;
                    }
                }

                for (let c = 0; c < 3; c++) {

                    vertexFace(triangle, 0, tb, t, o + c * 3, ta, c, true);
                    vertexFace(t, o, ta, triangle, c * 3, tb, c, false);
                }

                for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) edgeEdge(o, i, tb, j);
            }
        }
    }

    const volume = ({ boxes }: Tree, node: number) => {

        const o = node * 6;

        return boxes[o + 3] - boxes[o] + boxes[o + 4] - boxes[o + 1] + boxes[o + 5] - boxes[o + 2];
    };

    function bound(na: number, nb: number) {

        movedBox(b, nb, m, box);

        return squaredBetweenBoxes(a.boxes, na * 6, box);
    }

    function visit(na: number, nb: number, lower: number) {

        if (lower >= best) return;

        if (++steps % STEPS_PER_LOOK === 0) check();

        const innerA = a.right[na],
            innerB = b.right[nb];

        if (!innerA && !innerB) {

            leafPair(na, nb);

            return;
        }

        // Descend into the larger node.
        const splitA = innerA && (!innerB || volume(a, na) >= volume(b, nb));

        const [a1, b1, a2, b2] = splitA ? [na + 1, nb, innerA, nb] : [na, nb + 1, na, innerB];

        const d1 = bound(a1, b1),
            d2 = bound(a2, b2);

        if (d1 <= d2) {

            visit(a1, b1, d1);
            visit(a2, b2, d2);
        } else {

            visit(a2, b2, d2);
            visit(a1, b1, d1);
        }
    }

    visit(0, 0, bound(0, 0));

    if (!found) return null;

    const raw = Math.sqrt(best);

    if (raw < 1e-9) return { distance: 0, a: [found.a.x, found.a.y, found.a.z], b: [found.b.x, found.b.y, found.b.z] };

    const pa = onTrueSurface(a, found.a),
        pb = trueMoved(b, found.b, m);

    const direction = [found.b.x - found.a.x, found.b.y - found.a.y, found.b.z - found.a.z];

    const distance = direction.reduce((sum, d, k) => sum + (d * (pb[k] - pa[k])) / raw, 0);

    return { distance: Math.max(0, distance), a: pa, b: pb };
}

// The point was found in A's coordinates, the normals of its triangle are in B's.
function trueMoved(tree: Tree, nearest: Nearest, m: Relative) {

    const dx = nearest.x - m[3],
        dy = nearest.y - m[7],
        dz = nearest.z - m[11];

    const local = {
        ...nearest,
        x: m[0] * dx + m[4] * dy + m[8] * dz,
        y: m[1] * dx + m[5] * dy + m[9] * dz,
        z: m[2] * dx + m[6] * dy + m[10] * dz,
    };

    return apply(m, ...onTrueSurface(tree, local));
}

const MAX_VERTICES = 3000;

const MAX_EDGES = 3000;

const AREA_SAMPLES = 500;

interface Deepest {
    depth: number;
    /** The surface point of the first part and the nearest exit, in the second part's coordinates. */
    point: number[];
    exit: number[];
}

/** Deepest surface point of inner within the material of outer. m takes inner's coordinates into outer's. */
function deepestInside(inner: Tree, outer: Tree, m: Relative, check: Check): Deepest | null {

    if (!outer.closed) return null;

    const region = new Float64Array(6);

    movedBox(inner, 0, m, region);

    for (let k = 0; k < 3; k++) {

        region[k] = Math.max(region[k], outer.boxes[k]);
        region[k + 3] = Math.min(region[k + 3], outer.boxes[k + 3]);

        if (region[k + 3] - region[k] < TOUCHING_MM / 2) return null;
    }

    let best: Deepest | null = null;

    let bestTriangle = -1;

    const near = newNearest();

    // The point is on a flat triangle; its true position on a round face decides the depth.
    function probe(triangle: number, u: number, v: number, w: number) {

        check();

        const o = triangle * 9,
            t = inner.triangles;

        const lx = t[o] * u + t[o + 3] * v + t[o + 6] * w,
            ly = t[o + 1] * u + t[o + 4] * v + t[o + 7] * w,
            lz = t[o + 2] * u + t[o + 5] * v + t[o + 8] * w;

        const [x, y, z] = apply(m, ...onTrueSurface(inner, { squared: 0, triangle, x: lx, y: ly, z: lz, u, v, w }));

        if (x < region[0] || y < region[1] || z < region[2] || x > region[3] || y > region[4] || z > region[5]) return false;

        const enough = best?.depth ?? TOUCHING_MM;

        near.squared = Infinity;
        near.triangle = -1;
        nearestPoint(outer, x, y, z, near, enough);

        const raw = Math.sqrt(near.squared);

        if (raw <= enough || !isInside(outer, x, y, z)) return false;

        const exit = onTrueSurface(outer, near);

        const depth = ((near.x - x) * (exit[0] - x) + (near.y - y) * (exit[1] - y) + (near.z - z) * (exit[2] - z)) / raw;

        if (depth <= enough) return false;
        best = { depth, point: [x, y, z], exit };
        bestTriangle = triangle;

        return true;
    }

    const local = new Float64Array(9);

    const count = inner.triangles.length / 9;

    const inside: { triangle: number; area: number }[] = [];

    let total = 0;

    // Triangles that reach into the shared box, with the area of the part that does.
    for (let t = 0; t < count; t++) {

        const o = t * 9;

        for (let c = 0; c < 9; c += 3) local.set(apply(m, inner.triangles[o + c], inner.triangles[o + c + 1], inner.triangles[o + c + 2]), c);

        let outside = false,
            share = 1;

        for (let k = 0; k < 3 && !outside; k++) {

            const low = Math.min(local[k], local[k + 3], local[k + 6]),
                high = Math.max(local[k], local[k + 3], local[k + 6]);

            outside = low > region[k + 3] || high < region[k];

            if (high > low) share *= Math.max(1e-6, (Math.min(high, region[k + 3]) - Math.max(low, region[k])) / (high - low));
        }

        if (outside) continue;

        const ux = local[3] - local[0],
            uy = local[4] - local[1],
            uz = local[5] - local[2];

        const vx = local[6] - local[0],
            vy = local[7] - local[1],
            vz = local[8] - local[2];

        const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * share;

        inside.push({ triangle: t, area });
        total += area;
    }

    const vertexStride = Math.max(1, Math.ceil((inside.length * 3) / MAX_VERTICES)),
        edgeStride = Math.max(1, Math.ceil((inside.length * 3) / MAX_EDGES));

    for (let i = 0; i < inside.length * 3; i += vertexStride) {

        const c = i % 3;

        probe(inside[Math.floor(i / 3)].triangle, c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0);
    }

    // Two edges can cross without a corner inside. The middle of each stretch between crossings is deepest.
    const cuts: number[] = [];

    for (let i = 0; i < inside.length * 3; i += edgeStride) {

        check();

        const { triangle } = inside[Math.floor(i / 3)],
            c = i % 3;

        const p = triangle * 9 + c * 3,
            q = triangle * 9 + ((c + 1) % 3) * 3;

        const [px, py, pz] = apply(m, inner.triangles[p], inner.triangles[p + 1], inner.triangles[p + 2]),
            [qx, qy, qz] = apply(m, inner.triangles[q], inner.triangles[q + 1], inner.triangles[q + 2]);

        crossings(outer, px, py, pz, qx - px, qy - py, qz - pz, cuts);

        if (!cuts.length) continue;
        cuts.push(0, 1);
        cuts.sort((a, b) => a - b);

        for (let k = 1; k < cuts.length; k++) {

            const s = (cuts[k - 1] + cuts[k]) / 2;

            const weights = [0, 0, 0];

            weights[c] = 1 - s;
            weights[(c + 1) % 3] = s;
            probe(triangle, weights[0], weights[1], weights[2]);
        }
    }

    // Faces, more densely where more of their area could be inside. The R2 sequence spreads evenly.
    for (const { triangle, area } of inside) {

        const samples = Math.max(1, Math.round((AREA_SAMPLES * area) / (total || 1)));

        probe(triangle, 1 / 3, 1 / 3, 1 / 3);

        for (const [u, v] of spread(inner, triangle, m, region, samples)) probe(triangle, 1 - u - v, u, v);
    }

    // Walk uphill from the best sample to the deepest point of its face.
    if (best) {

        const triangle = bestTriangle;

        const o = triangle * 9;

        let [u, v] = weightsOf(inner, o, m, (best as Deepest).point);

        for (let step = 0.25; step > 1e-3; step /= 2) {

            for (let moved = true, guard = 0; moved && guard < 8; guard++) {

                moved = false;

                for (const [du, dv] of [
                    [step, 0],
                    [-step, 0],
                    [0, step],
                    [0, -step],
                    [step, -step],
                    [-step, step],
                ]) {

                    const nu = u + du,
                        nv = v + dv;

                    if (nu < 0 || nv < 0 || nu + nv > 1 || !probe(triangle, 1 - nu - nv, nu, nv)) continue;
                    u = nu;
                    v = nv;
                    moved = true;
                }
            }
        }
    }

    return best;
}

/** Corner weights of a point on a triangle. */
function weightsOf({ triangles }: Tree, o: number, m: Relative, point: number[]) {

    const near = newNearest();

    const moved = new Float64Array(9);

    for (let c = 0; c < 9; c += 3) moved.set(apply(m, triangles[o + c], triangles[o + c + 1], triangles[o + c + 2]), c);
    nearestOnTriangle(moved, 0, point[0], point[1], point[2], near);

    return [near.v, near.w];
}

// A face can be far larger than the shared box, so samples aim at the part of it inside the box.
function* spread({ triangles }: Tree, triangle: number, m: Relative, region: Float64Array, samples: number) {

    const o = triangle * 9;

    const corners = [0, 3, 6].map((c) => apply(m, triangles[o + c], triangles[o + c + 1], triangles[o + c + 2]));

    let polygon = corners.map((p, c) => [...p, c === 1 ? 1 : 0, c === 2 ? 1 : 0]);

    for (let k = 0; k < 6 && polygon.length > 2; k++) {

        const axis = k % 3,
            side = k < 3 ? 1 : -1;

        const kept: number[][] = [];

        polygon.forEach((p, i) => {

            const q = polygon[(i + 1) % polygon.length];

            const dp = side * (p[axis] - region[k]),
                dq = side * (q[axis] - region[k]);

            if (dp >= 0) kept.push(p);

            if (dp >= 0 !== dq >= 0) kept.push(p.map((value, n) => value + ((q[n] - value) * dp) / (dp - dq)));
        });
        polygon = kept;
    }

    if (polygon.length < 3) return;

    const middle = [3, 4].map((n) => polygon.reduce((sum, p) => sum + p[n], 0) / polygon.length);

    yield middle as [number, number];

    // The largest wedge gets as many samples as any other: the wedges of a clipped triangle are alike.
    for (let i = 0; i < samples; i++) {

        const p = polygon[i % polygon.length],
            q = polygon[(i + 1) % polygon.length];

        let s = (0.5 + i * 0.7548776662466927) % 1,
            t = (0.5 + i * 0.5698402909980532) % 1;

        if (s + t > 1) [s, t] = [1 - s, 1 - t];

        yield [middle[0] + (p[3] - middle[0]) * s + (q[3] - middle[0]) * t, middle[1] + (p[4] - middle[1]) * s + (q[4] - middle[1]) * t] as [number, number];
    }
}

const inverse = (m: Relative) => relate(m, Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0));

/** Compares two placed trees in the coordinates of the first. Null when they are farther apart than limit. */
function compare(a: Tree, b: Tree, m: Relative, limit: number, check: Check): (Contact & { depth?: number }) | null {

    const contact = separation(a, b, m, Math.max(limit, TOUCHING_MM * 2), check);

    const back = inverse(m);

    const contained = () => {

        for (let i = 0; i < b.seeds.length; i += 3) {

            check();

            if (isInside(a, ...(apply(m, b.seeds[i], b.seeds[i + 1], b.seeds[i + 2]) as [number, number, number]))) return true;
        }

        for (let i = 0; i < a.seeds.length; i += 3) {

            check();

            if (isInside(b, ...(apply(back, a.seeds[i], a.seeds[i + 1], a.seeds[i + 2]) as [number, number, number]))) return true;
        }

        return false;
    };

    // Surfaces that never meet can still hide one solid inside the other.
    const touching = contact !== null && contact.distance <= TOUCHING_MM;

    if (!touching && !contained()) return contact;

    const ofB = deepestInside(b, a, m, check),
        ofA = deepestInside(a, b, back, check);

    if (ofB && ofB.depth >= (ofA?.depth ?? 0)) return { distance: 0, depth: ofB.depth, a: ofB.exit, b: ofB.point };

    if (ofA) return { distance: 0, depth: ofA.depth, a: apply(m, ...(ofA.point as [number, number, number])), b: apply(m, ...(ofA.exit as [number, number, number])) };

    return (touching && coincident(a, b, back)) || contact;
}

// Two copies of a solid in the same place have every surface point on the other's surface. The
// material behind a few of their faces tells them apart from solids that only touch.
function coincident(a: Tree, b: Tree, back: Relative) {

    const count = a.triangles.length / 9;

    const { triangles: t, normals } = a;

    const reach = 2 * Math.hypot(a.boxes[3] - a.boxes[0], a.boxes[4] - a.boxes[1], a.boxes[5] - a.boxes[2]);

    const found: number[] = [];

    for (let i = 0; i < count; i += Math.ceil(count / 16)) {

        const o = i * 9;

        const [x, y, z] = [0, 1, 2].map((k) => (t[o + k] + t[o + 3 + k] + t[o + 6 + k]) / 3);

        const [dx, dy, dz] = [0, 1, 2].map((k) => -normals[o + k] * reach);

        const wall = crossings(a, x, y, z, dx, dy, dz, found)
            .filter((s) => s * reach > TOUCHING_MM * 2)
            .sort((p, q) => p - q)[0];

        if (wall === undefined) continue;

        const [mx, my, mz] = [x + (dx * wall) / 2, y + (dy * wall) / 2, z + (dz * wall) / 2],
            other = apply(back, mx, my, mz) as [number, number, number];

        if (!isInside(a, mx, my, mz) || !isInside(b, ...other)) continue;

        const exit = newNearest();

        nearestPoint(b, ...other, exit);

        return { distance: 0, depth: Math.sqrt(exit.squared), a: [mx, my, mz], b: [mx, my, mz] };
    }

    return null;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

function findPart({ parts }: Model, id: string) {

    const part = parts.find((entry) => entry.id === id);

    if (!part) throw new DesignFormatError('Unknown part ' + id + '. The design has ' + parts.map((entry) => entry.id).join(', ') + '.');

    return part;
}

const transformOf = (part: Model['parts'][number], pose?: Pose) => (pose && Object.hasOwn(pose, part.id) ? pose[part.id] : part.transform);

/** Shortest distance or overlap of two parts, in the saved assembly or a pose. Gives up after maxMs. */
function between(design: Model, partA: string, partB: string, pose?: Pose, maxMs = MAX_MS): PartDistance {

    const a = findPart(design, partA),
        b = findPart(design, partB);

    if (a === b) throw new DesignFormatError('Choose two different parts.');

    const check = createCheck(maxMs, 'These two parts are too detailed to measure. Simplify one of them.');

    const world = toMatrix(transformOf(a, pose));

    const [treeA, treeB] = [treeOf(a.mesh), treeOf(b.mesh)];

    check();

    const result = compare(treeA, treeB, relate(world, toMatrix(transformOf(b, pose))), Infinity, check);

    if (!result) throw new DesignFormatError('These parts have no measurable surface.');

    const point = ([x, y, z]: number[]) => apply(world, x, y, z).map(round);

    return {
        distanceMm: round(result.distance),
        overlap: result.depth !== undefined,
        ...(result.depth === undefined ? {} : { depthMm: round(result.depth) }),
        pointA: point(result.a),
        pointB: point(result.b),
    };
}

/** Pairs of parts that overlap or are closer than limitMm, worst first. */
function clearances(design: Model, { limitMm = 1, parts: only, unjointed, poses, maxMs = MAX_MS }: ClearanceOptions = {}): Clearance[] {

    only?.forEach((id) => findPart(design, id));

    const check = createCheck(
        maxMs,
        'Too many parts are close together to measure them all at once. ' + (only?.length ? 'Measure two of them at a time.' : 'Name the parts to check.'),
    );

    const limit = Math.max(0, limitMm);

    const { parts } = design;

    const bodies = parts.map((part) => ({ part, tree: treeOf(part.mesh) }));

    const joints = new Map<string, string>();

    for (const { id, partA, partB } of design.joints ?? []) joints.set([partA, partB].sort().join(' '), id);

    const worst = new Map<string, Clearance>();

    // Parts that move together keep their distance, so most poses need no new measurement.
    const measured = new Map<string, Relative>();

    const steps: (Pose | undefined)[] = poses?.length ? poses : [undefined];

    steps.forEach((pose, step) => {

        const placed = bodies.map(({ part, tree }) => {

            const matrix = toMatrix(transformOf(part, pose));

            const box = new Float64Array(6);

            movedBox(tree, 0, matrix, box);

            return { matrix, box };
        });

        for (let i = 0; i < parts.length; i++)
            for (let j = i + 1; j < parts.length; j++) {

                if (only?.length && !only.includes(parts[i].id) && !only.includes(parts[j].id)) continue;

                const joint = joints.get([parts[i].id, parts[j].id].sort().join(' '));

                if (unjointed && joint) continue;

                if (squaredBetweenBoxes(placed[i].box, 0, placed[j].box) > limit * limit) continue;

                const name = i + ' ' + j,
                    m = relate(placed[i].matrix, placed[j].matrix);

                const last = measured.get(name);

                if (last?.every((value, k) => Math.abs(value - m[k]) < 1e-6)) continue;
                measured.set(name, m);
                check();

                const result = compare(bodies[i].tree, bodies[j].tree, m, limit, check);

                if (!result || (result.depth === undefined && result.distance >= limit && result.distance > TOUCHING_MM)) continue;

                const entry: Clearance = {
                    parts: [parts[i].id, parts[j].id],
                    joint,
                    distanceMm: round(result.distance),
                    overlap: result.depth !== undefined,
                    depthMm: result.depth === undefined ? undefined : round(result.depth),
                    atPose: poses?.length ? step + 1 : undefined,
                };

                const known = worst.get(name);

                if (!known || byWorst(entry, known) < 0) worst.set(name, entry);
            }
    });

    return [...worst.values()]
        .sort(byWorst)
        .slice(0, MAX_PAIRS)
        .map((entry) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)) as unknown as Clearance);
}

const byWorst = (a: Clearance, b: Clearance) => (b.depthMm ?? 0) - (a.depthMm ?? 0) || a.distanceMm - b.distanceMm;

export const $$measure = { between, clearances } as const;
