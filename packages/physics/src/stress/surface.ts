import type { MeshData } from '@repo/types';

export type Point = [number, number, number];

export type FaceKind = 'flat' | 'hole' | 'round' | 'curved';

export interface Face {
    kind: FaceKind;
    /** Middle of the face, on it for a flat one and on the axis for a round one. */
    center: Point;
    /** Out of the material, for a flat face. */
    normal?: Point;
    /** Direction of a round face. */
    axis?: Point;
    /** A point on the axis of a face that goes only part of the way round. */
    pivot?: Point;
    radius?: number;
    /** Whether it curves inwards, as a hole or a rounded inside corner does. */
    isInside?: boolean;
    area: number;
    low: Point;
    high: Point;
}

/** The skin of a part in millimetres. Every face has its own vertices, so edges stay sharp. */
export interface Surface {
    points: Float64Array;
    /** Out of the material, smooth over a face. */
    normals: Float64Array;
    triangles: Uint32Array;
    /** Out of the material, per triangle. */
    flats: Float64Array;
    areas: Float64Array;
    faceOf: Uint32Array;
    faces: Face[];
    low: Point;
    high: Point;
    volume: number;
    /** Ends of the sharp inside edges, where the calculated stress has no limit. */
    corners: Float64Array;
    /** How many solids it is made of, or a few more when they share a face. More than one when they were never fused. */
    solids: number;
}

const CREASE = Math.cos((40 * Math.PI) / 180);

function createSets(count: number) {

    const owner = Uint32Array.from({ length: count }, (_, i) => i);

    function find(v: number) {

        while (owner[v] !== v) {

            owner[v] = owner[owner[v]];
            v = owner[v];
        }

        return v;
    }

    return { find, join: (a: number, b: number) => void (owner[find(a)] = find(b)) };
}

/** Numbers equal positions alike. */
function weld(points: Float64Array, tolerance: number) {

    const seen = new Map<string, number>();

    return Uint32Array.from({ length: points.length / 3 }, (_, v) => {

        const key = [0, 1, 2].map((k) => Math.round(points[v * 3 + k] / tolerance)).join();

        const known = seen.get(key);

        if (known !== undefined) return known;
        seen.set(key, v);

        return v;
    });
}

const dot = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) => a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2];

export function readSurface(mesh: MeshData): Surface {

    const points = new Float64Array(mesh.vertices.length * 3);

    mesh.vertices.forEach(({ x, y, z }, i) => points.set([x * 1000, y * 1000, z * 1000], i * 3));

    const low: Point = [Infinity, Infinity, Infinity],
        high: Point = [-Infinity, -Infinity, -Infinity];

    points.forEach((value, i) => {

        low[i % 3] = Math.min(low[i % 3], value);
        high[i % 3] = Math.max(high[i % 3], value);
    });

    const size = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);

    const kept: number[] = [],
        flats: number[] = [],
        areas: number[] = [];

    let volume = 0;

    for (const [a, b, c] of mesh.triangles) {

        const u = [0, 1, 2].map((k) => points[b * 3 + k] - points[a * 3 + k]),
            v = [0, 1, 2].map((k) => points[c * 3 + k] - points[a * 3 + k]);

        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];

        const length = Math.hypot(...n);

        volume += (n[0] * (points[a * 3] - low[0]) + n[1] * (points[a * 3 + 1] - low[1]) + n[2] * (points[a * 3 + 2] - low[2])) / 6;

        if (length <= 1e-12 * size * size) continue;
        kept.push(a, b, c);
        flats.push(n[0] / length, n[1] / length, n[2] / length);
        areas.push(length / 2);
    }

    const triangles = Uint32Array.from(kept);

    if (volume < 0) {

        volume = -volume;

        for (let i = 0; i < flats.length; i++) flats[i] = -flats[i];

        for (let t = 0; t < triangles.length; t += 3) [triangles[t + 1], triangles[t + 2]] = [triangles[t + 2], triangles[t + 1]];
    }

    return { ...split(points, triangles, Float64Array.from(flats), Float64Array.from(areas), size), low, high, volume };
}

/** Finds the faces a person would name, and gives each its own vertices. */
function split(points: Float64Array, triangles: Uint32Array, flats: Float64Array, areas: Float64Array, size: number) {

    const count = areas.length;

    const sets = createSets(count);

    // The kernel meshes every CAD face with its own vertices, so an edge between two vertex numbers
    // lies inside a face, unless it is a crease of a mesh that came from elsewhere.
    const inside = new Map<number, number>();

    const wide = points.length / 3;

    const welded = weld(points, size * 1e-6);

    const around = new Map<number, number[]>();

    for (let t = 0; t < count; t++) {

        for (let e = 0; e < 3; e++) {

            const a = triangles[t * 3 + e],
                b = triangles[t * 3 + ((e + 1) % 3)];

            const key = Math.min(a, b) * wide + Math.max(a, b);

            const other = inside.get(key);

            if (other === undefined) inside.set(key, t);
            else if (dot(flats, t * 3, flats, other * 3) > CREASE) sets.join(t, other);

            const shared = Math.min(welded[a], welded[b]) * wide + Math.max(welded[a], welded[b]);

            const list = around.get(shared);

            if (list) list.push(t);
            else around.set(shared, [t]);
        }
    }

    const describe = () => {

        const members = new Map<number, number[]>();

        for (let t = 0; t < count; t++) {

            const root = sets.find(t);

            const list = members.get(root);

            if (list) list.push(t);
            else members.set(root, [t]);
        }

        return new Map([...members].map(([root, list]) => [root, describeFace(points, triangles, flats, areas, list, size)]));
    };

    // A cut can leave one plane or one hole in several CAD faces. A person sees one.
    const first = describe();

    for (const list of around.values()) {

        for (const t of list) {

            const a = first.get(sets.find(list[0])),
                b = first.get(sets.find(t));

            if (a && b && a !== b && isSameFace(a, b, size)) sets.join(sets.find(t), sets.find(list[0]));
        }
    }

    const found = [...describe()].sort(([, a], [, b]) => b.area - a.area);

    const numbers = new Map(found.map(([root], i) => [root, i]));

    const faceOf = Uint32Array.from({ length: count }, (_, t) => numbers.get(sets.find(t))!);

    const own = new Map<number, number>();

    const placed: number[] = [];

    const renumbered = triangles.map((v, i) => {

        const key = welded[v] * found.length + faceOf[Math.floor(i / 3)];

        const known = own.get(key);

        if (known !== undefined) return known;
        own.set(key, placed.length / 3);
        placed.push(points[v * 3], points[v * 3 + 1], points[v * 3 + 2]);

        return placed.length / 3 - 1;
    });

    const normals = new Float64Array(placed.length);

    renumbered.forEach((v, i) => {

        const t = Math.floor(i / 3);

        for (let k = 0; k < 3; k++) normals[v * 3 + k] += flats[t * 3 + k] * areas[t];
    });

    for (let v = 0; v < normals.length; v += 3) {

        const length = Math.hypot(normals[v], normals[v + 1], normals[v + 2]) || 1;

        for (let k = 0; k < 3; k++) normals[v + k] /= length;
    }

    return {
        points: Float64Array.from(placed),
        normals,
        triangles: renumbered,
        flats,
        areas,
        faceOf,
        faces: found.map(([, face]) => face),
        corners: insideCorners(points, triangles, flats, around),
        solids: countSolids(points, triangles, around),
    };
}

/** Pieces that merely touch may share an edge too, but then four triangles meet there. */
function countSolids(points: Float64Array, triangles: Uint32Array, around: Map<number, number[]>) {

    const sets = createSets(triangles.length / 3);

    let open: number | undefined;

    for (const list of around.values()) {

        if (list.length === 2) sets.join(list[0], list[1]);

        // Where the mesh has a hole, nobody can tell the pieces apart.
        if (list.length === 1) {

            open ??= list[0];
            sets.join(list[0], open);
        }
    }

    const volumes = new Map<number, number>();

    for (let t = 0; t * 3 < triangles.length; t++) {

        const [a, b, c] = [0, 1, 2].map((e) => [0, 1, 2].map((k) => points[triangles[t * 3 + e] * 3 + k] - points[triangles[0] * 3 + k]) as Point);

        const n = cross(b, c);

        const root = sets.find(t);

        volumes.set(root, (volumes.get(root) ?? 0) + a[0] * n[0] + a[1] * n[1] + a[2] * n[2]);
    }

    // The skin of a hollow faces the other way.
    return [...volumes.values()].filter((volume) => volume > 0).length;
}

/** Edges where two faces meet like the inside of a box. */
function insideCorners(points: Float64Array, triangles: Uint32Array, flats: Float64Array, around: Map<number, number[]>) {

    const corners: number[] = [];

    for (const list of around.values()) {

        if (list.length !== 2) continue;

        const [s, t] = list;

        if (dot(flats, s * 3, flats, t * 3) > CREASE) continue;

        // The far corner of one triangle lies in front of the other: the material opens towards us.
        const base = triangles[s * 3] * 3;

        const height = [0, 1, 2].map((e) => {

            const v = triangles[t * 3 + e] * 3;

            return [0, 1, 2].reduce((sum, k) => sum + (points[v + k] - points[base + k]) * flats[s * 3 + k], 0);
        });

        const peak = Math.max(...height);

        if (peak <= Math.abs(Math.min(...height))) continue;

        const edge = [0, 1, 2].filter((e) => height[e] < peak * 0.5);

        if (edge.length !== 2) continue;

        for (const e of edge) corners.push(points[triangles[t * 3 + e] * 3], points[triangles[t * 3 + e] * 3 + 1], points[triangles[t * 3 + e] * 3 + 2]);
    }

    return Float64Array.from(corners);
}

function isSameFace(a: Face, b: Face, size: number) {

    if (a.kind === 'flat' && b.kind === 'flat') {

        const same = dot(a.normal!, 0, b.normal!, 0);

        return same > 0.9999 && Math.abs(dot(a.normal!, 0, a.center, 0) - dot(a.normal!, 0, b.center, 0)) < size * 1e-4;
    }

    if (!a.axis || !b.axis || !a.radius || !b.radius || a.kind !== b.kind) return false;

    // A hole that was drawn as a circle comes in two halves, whose middles lie on either side of the axis.
    const [from, to] = [a.pivot ?? a.center, b.pivot ?? b.center];

    const offset = [0, 1, 2].map((k) => to[k] - from[k]);

    const along = dot(offset, 0, a.axis, 0);

    return (
        Math.abs(dot(a.axis, 0, b.axis, 0)) > 0.9995 &&
        Math.abs(a.radius - b.radius) < a.radius * 0.01 + 1e-3 &&
        Math.hypot(...offset.map((v, k) => v - along * a.axis![k])) < a.radius * 0.02 + 1e-3
    );
}

function describeFace(points: Float64Array, triangles: Uint32Array, flats: Float64Array, areas: Float64Array, list: number[], size: number): Face {

    const low: Point = [Infinity, Infinity, Infinity],
        high: Point = [-Infinity, -Infinity, -Infinity],
        mean: Point = [0, 0, 0],
        normal: Point = [0, 0, 0];

    const spread = new Float64Array(9);

    let area = 0;

    for (const t of list) {

        area += areas[t];

        for (let k = 0; k < 3; k++) {

            normal[k] += flats[t * 3 + k] * areas[t];

            for (let j = 0; j < 3; j++) spread[k * 3 + j] += flats[t * 3 + k] * flats[t * 3 + j] * areas[t];

            for (let e = 0; e < 3; e++) {

                const value = points[triangles[t * 3 + e] * 3 + k];

                mean[k] += (value * areas[t]) / 3;
                low[k] = Math.min(low[k], value);
                high[k] = Math.max(high[k], value);
            }
        }
    }

    for (let k = 0; k < 3; k++) mean[k] /= area;

    const length = Math.hypot(...normal);

    const unit = normal.map((v) => v / (length || 1)) as Point;

    const base = { area, low, high, center: mean };

    if (list.every((t) => dot(flats, t * 3, unit, 0) > 0.9998)) return { ...base, kind: 'flat', normal: unit };

    // The normals of a cylinder all lie in one plane, which its axis is square to.
    const { values, vectors } = eigen(spread);

    const least = values.indexOf(Math.min(...values));

    const axis = [0, 1, 2].map((k) => vectors[k * 3 + least]) as Point;

    if (values[least] > area * 1e-3) return { ...base, kind: 'curved' };

    const circle = fitCircle(points, triangles, list, axis);

    if (!circle || circle.error > Math.max(circle.radius * 0.03, size * 1e-4)) return { ...base, kind: 'curved' };

    // Outward normals of a hole point at its axis.
    const facing = list.reduce((sum, t) => {

        const v = triangles[t * 3] * 3;

        return sum + [0, 1, 2].reduce((part, k) => part + flats[t * 3 + k] * (points[v + k] - circle.center[k]), 0) * areas[t];
    }, 0);

    const along = dot(mean, 0, axis, 0) - dot(circle.center, 0, axis, 0);

    const center = circle.center.map((v, k) => v + along * axis[k]) as Point;

    // A quarter of a cylinder is a fillet, not something a pin or a bearing sits on.
    const isWhole = length < area * 0.45;

    const isInside = facing < 0;

    if (!isWhole) return { ...base, kind: 'curved', axis, pivot: center, radius: circle.radius, isInside, center: mean };

    return { ...base, kind: isInside ? 'hole' : 'round', axis, radius: circle.radius, isInside, center };
}

function fitCircle(points: Float64Array, triangles: Uint32Array, list: number[], axis: Point) {

    const helper: Point = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];

    const u = cross(axis, helper);

    const scale = Math.hypot(...u);

    for (let k = 0; k < 3; k++) u[k] /= scale;

    const v = cross(axis, u);

    const flat = [...new Set(list.flatMap((t) => [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]]))].map((i) => [dot(points, i * 3, u, 0), dot(points, i * 3, v, 0)]);

    const mx = flat.reduce((sum, [x]) => sum + x, 0) / flat.length,
        my = flat.reduce((sum, [, y]) => sum + y, 0) / flat.length;

    let xx = 0,
        xy = 0,
        yy = 0,
        xr = 0,
        yr = 0,
        rr = 0;

    for (const [px, py] of flat) {

        const x = px - mx,
            y = py - my,
            r = x * x + y * y;

        xx += x * x;
        xy += x * y;
        yy += y * y;
        xr += x * r;
        yr += y * r;
        rr += r;
    }

    const det = xx * yy - xy * xy;

    if (det <= 1e-12 * (xx + yy) ** 2) return undefined;

    const cx = (xr * yy - yr * xy) / (2 * det),
        cy = (yr * xx - xr * xy) / (2 * det);

    const radius = Math.sqrt(rr / flat.length + cx * cx + cy * cy);

    const error = Math.max(...flat.map(([x, y]) => Math.abs(Math.hypot(x - mx - cx, y - my - cy) - radius)));

    return { radius, error, center: [0, 1, 2].map((k) => (cx + mx) * u[k] + (cy + my) * v[k]) as Point };
}

export function cross(a: ArrayLike<number>, b: ArrayLike<number>): Point {

    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Eigenvalues and eigenvectors (in columns) of a small symmetric matrix, by Jacobi rotations. */
export function eigen(matrix: ArrayLike<number>, n = 3) {

    const a = Float64Array.from(matrix);

    const vectors = Float64Array.from({ length: n * n }, (_, i) => (i % (n + 1) ? 0 : 1));

    for (let sweep = 0; sweep < 40; sweep++) {

        let off = 0,
            diagonal = 0;

        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) i === j ? (diagonal += Math.abs(a[i * n + j])) : (off += Math.abs(a[i * n + j]));

        if (off <= 1e-14 * diagonal) break;

        for (let p = 0; p < n; p++) {

            for (let q = p + 1; q < n; q++) {

                if (!a[p * n + q]) continue;

                const theta = (a[q * n + q] - a[p * n + p]) / (2 * a[p * n + q]);

                const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));

                const c = 1 / Math.sqrt(t * t + 1),
                    s = t * c;

                turnColumns(a, n, p, q, c, s);
                turnRows(a, n, p, q, c, s);
                turnColumns(vectors, n, p, q, c, s);
            }
        }
    }

    return { values: Array.from({ length: n }, (_, i) => a[i * n + i]), vectors };
}

function turnColumns(a: Float64Array, n: number, p: number, q: number, c: number, s: number) {

    for (let k = 0; k < n; k++) {

        const x = a[k * n + p],
            y = a[k * n + q];

        a[k * n + p] = c * x - s * y;
        a[k * n + q] = s * x + c * y;
    }
}

function turnRows(a: Float64Array, n: number, p: number, q: number, c: number, s: number) {

    for (let k = 0; k < n; k++) {

        const x = a[p * n + k],
            y = a[q * n + k];

        a[p * n + k] = c * x - s * y;
        a[q * n + k] = s * x + c * y;
    }
}

/** The face at a point: the one whose surface is nearest, the spot on it that is, and the face that comes next. */
export function faceAt({ points, triangles, faceOf, faces }: Surface, at: Point) {

    const nearest = new Float64Array(faces.length).fill(Infinity);

    let best = { squared: Infinity, s: 0, t: 0 },
        triangle = 0;

    for (let t = 0; t < faceOf.length; t++) {

        const found = nearestIn(points, triangles[t * 3] * 3, triangles[t * 3 + 1] * 3, triangles[t * 3 + 2] * 3, at);

        nearest[faceOf[t]] = Math.min(nearest[faceOf[t]], found.squared);

        if (found.squared < best.squared) {

            best = found;
            triangle = t;
        }
    }

    const face = faceOf[triangle];

    const next = nearest.reduce((closest, squared, i) => (i !== face && (closest < 0 || squared < nearest[closest]) ? i : closest), -1);

    const [a, b, c] = [0, 1, 2].map((e) => triangles[triangle * 3 + e] * 3);

    const spot = [0, 1, 2].map((k) => points[a + k] + best.s * (points[b + k] - points[a + k]) + best.t * (points[c + k] - points[a + k])) as Point;

    return { face, distance: Math.sqrt(best.squared), spot, ...(next >= 0 && { next: { face: next, distance: Math.sqrt(nearest[next]) } }) };
}

/** Where a triangle is nearest to a point, in shares of its first two sides, and the squared distance between them. */
function nearestIn(points: Float64Array, a: number, b: number, c: number, [px, py, pz]: Point) {

    const ax = points[a] - px,
        ay = points[a + 1] - py,
        az = points[a + 2] - pz;

    const ux = points[b] - points[a],
        uy = points[b + 1] - points[a + 1],
        uz = points[b + 2] - points[a + 2];

    const vx = points[c] - points[a],
        vy = points[c + 1] - points[a + 1],
        vz = points[c + 2] - points[a + 2];

    const uu = ux * ux + uy * uy + uz * uz,
        uv = ux * vx + uy * vy + uz * vz,
        vv = vx * vx + vy * vy + vz * vz,
        ua = ux * ax + uy * ay + uz * az,
        va = vx * ax + vy * ay + vz * az,
        aa = ax * ax + ay * ay + az * az;

    const at = (s: number, t: number) => ({ squared: Math.max(0, aa + s * s * uu + t * t * vv + 2 * (s * t * uv + s * ua + t * va)), s, t });

    const det = uu * vv - uv * uv;

    const s = (uv * va - vv * ua) / det,
        t = (uv * ua - uu * va) / det;

    if (det > 0 && s >= 0 && t >= 0 && s + t <= 1) return at(s, t);

    const clamp = (value: number) => Math.min(1, Math.max(0, value || 0));

    const onU = clamp(-ua / uu),
        onV = clamp(-va / vv),
        onW = clamp((uu - uv + ua - va) / (uu + vv - 2 * uv));

    return [at(onU, 0), at(0, onV), at(1 - onW, onW)].reduce((best, edge) => (edge.squared < best.squared ? edge : best));
}

/** Points spread over part of the skin, each with the area it stands for. */
export interface Samples {
    count: number;
    at: Float64Array;
    normal: Float64Array;
    area: Float64Array;
}

/** Planes that cut faces into pieces: `origin + n × step` along every axis. */
export interface Lattice {
    origin: ArrayLike<number>;
    step: ArrayLike<number>;
}

/**
 * Cuts faces along a lattice and stands a point in the middle of every piece. With the planes of the
 * grid each cell gets exactly the area that crosses it, however long and thin the triangles are.
 * With a spot, only pieces near it count.
 */
export function sampleFaces(surface: Surface, faces: Set<number>, { origin, step }: Lattice, near?: { at: Point; radius: number }): Samples {

    const at: number[] = [],
        normal: number[] = [],
        area: number[] = [];

    const { points, triangles, flats, faceOf } = surface;

    const slice = (shape: number[], axis: number, t: number): void => {

        if (axis === 3) return add(shape, t);

        let low = Infinity,
            high = -Infinity;

        for (let i = axis; i < shape.length; i += 3) {

            low = Math.min(low, shape[i]);
            high = Math.max(high, shape[i]);
        }

        const first = Math.floor((low - origin[axis]) / step[axis] + 1e-7),
            last = Math.ceil((high - origin[axis]) / step[axis] - 1e-7) - 1;

        if (last <= first) return slice(shape, axis + 1, t);

        for (let n = first; n <= last; n++) {

            let part = shape;

            if (n > first) part = clip(part, axis, origin[axis] + n * step[axis], 1);

            if (n < last) part = clip(part, axis, origin[axis] + (n + 1) * step[axis], -1);

            if (part.length >= 9) slice(part, axis + 1, t);
        }
    };

    const add = (shape: number[], t: number) => {

        const middle = [0, 0, 0];

        let total = 0;

        for (let i = 3; i + 5 < shape.length; i += 3) {

            const u = [0, 1, 2].map((k) => shape[i + k] - shape[k]),
                v = [0, 1, 2].map((k) => shape[i + 3 + k] - shape[k]);

            const piece = Math.hypot(...cross(u, v)) / 2;

            total += piece;

            for (let k = 0; k < 3; k++) middle[k] += (piece * (shape[k] + shape[i + k] + shape[i + 3 + k])) / 3;
        }

        if (!(total > 0)) return;

        const place = middle.map((value) => value / total);

        if (near && Math.hypot(...place.map((value, k) => value - near.at[k])) > near.radius) return;
        at.push(...place);
        normal.push(flats[t * 3], flats[t * 3 + 1], flats[t * 3 + 2]);
        area.push(total);
    };

    for (let t = 0; t < faceOf.length; t++) {

        if (!faces.has(faceOf[t])) continue;

        const corners = [0, 1, 2].map((e) => triangles[t * 3 + e] * 3);

        if (near && nearestIn(points, corners[0], corners[1], corners[2], near.at).squared > (near.radius * 1.5) ** 2) continue;

        slice(
            corners.flatMap((v) => [points[v], points[v + 1], points[v + 2]]),
            0,
            t,
        );
    }

    return { count: area.length, at: Float64Array.from(at), normal: Float64Array.from(normal), area: Float64Array.from(area) };
}

/** The part of a flat shape on one side of a plane square to an axis. */
function clip(shape: number[], axis: number, at: number, side: 1 | -1) {

    const out: number[] = [];

    for (let i = 0; i < shape.length; i += 3) {

        const j = (i + 3) % shape.length;

        const a = (shape[i + axis] - at) * side,
            b = (shape[j + axis] - at) * side;

        if (a >= 0) out.push(shape[i], shape[i + 1], shape[i + 2]);

        if (a >= 0 === b >= 0) continue;

        const t = a / (a - b);

        for (let k = 0; k < 3; k++) out.push(k === axis ? at : shape[i + k] + t * (shape[j + k] - shape[i + k]));
    }

    return out;
}

/** The skin in small triangles, fine enough to show how a value changes across a flat face. */
export interface Skin {
    points: Float64Array;
    normals: Float64Array;
    triangles: Uint32Array;
    faceOf: Uint32Array;
}

/**
 * Turns the shared edge of two flat neighbours when that makes both of them rounder. A flat face full of
 * long slivers would otherwise need ten times as many triangles.
 */
function turnEdges(points: number[], triangles: number[], faceOf: number[]) {

    const wide = points.length;

    const corner = [0, 0, 0, 0];

    /** Twice the area as an arrow, and how blunt the corner at `c` is, over the edge from a to b. */
    const look = (a: number, b: number, c: number) => {

        const u = [0, 1, 2].map((k) => points[a * 3 + k] - points[c * 3 + k]),
            v = [0, 1, 2].map((k) => points[b * 3 + k] - points[c * 3 + k]);

        const n = cross(u, v);

        const size = Math.hypot(...n);

        return { n, size, blunt: (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (size || 1e-30) };
    };

    for (let pass = 0; pass < 4; pass++) {

        const seen = new Map<number, number>(),
            done = new Uint8Array(faceOf.length);

        let turned = 0;

        for (let t = 0; t < faceOf.length; t++) {

            for (let e = 0; e < 3 && !done[t]; e++) {

                const [a, b, c] = [triangles[t * 3 + e], triangles[t * 3 + ((e + 1) % 3)], triangles[t * 3 + ((e + 2) % 3)]];

                const other = seen.get(b * wide + a);

                if (other === undefined) {

                    seen.set(a * wide + b, t * 3 + e);
                    continue;
                }

                const o = Math.floor(other / 3);

                if (done[o] || faceOf[o] !== faceOf[t]) continue;

                const d = triangles[o * 3 + (((other % 3) + 2) % 3)];

                const here = look(a, b, c),
                    there = look(b, a, d);

                // Two angles that add up to more than half a turn, seen through their cotangents.
                if (here.blunt + there.blunt >= -1e-6) continue;

                if (here.n[0] * there.n[0] + here.n[1] * there.n[1] + here.n[2] * there.n[2] < 0.999999 * here.size * there.size) continue;

                corner[0] = a;
                corner[1] = d;
                corner[2] = b;
                corner[3] = c;

                for (const [at, i, j, k] of [
                    [t, 0, 1, 3],
                    [o, 1, 2, 3],
                ]) {

                    triangles[at * 3] = corner[i];
                    triangles[at * 3 + 1] = corner[j];
                    triangles[at * 3 + 2] = corner[k];
                    done[at] = 1;
                }

                turned++;
            }
        }

        if (!turned) break;
    }
}

/**
 * Cuts the skin until no edge is longer than `edge`. Triangles that are too large every way become four.
 * One that is only too long becomes a ladder between its two long sides, so no slivers pile up.
 */
export function refine(surface: Surface, edge: number, limit: number): Skin {

    const points = [...surface.points],
        normals = [...surface.normals];

    const start = [...surface.triangles];

    turnEdges(points, start, [...surface.faceOf]);

    const triangles: number[] = [],
        faceOf: number[] = [];

    const middles = new Map<string, number>();

    // Rounded, or the same edge could be too long for one neighbour and short enough for the other.
    const long = (a: number, b: number) => Math.fround(Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1], points[a * 3 + 2] - points[b * 3 + 2]));

    const isLong = (a: number, b: number) => long(a, b) > edge;

    const middle = (a: number, b: number) => {

        const key = Math.min(a, b) + ' ' + Math.max(a, b);

        const known = middles.get(key);

        if (known !== undefined) return known;

        const index = points.length / 3;

        const n = [0, 1, 2].map((k) => normals[a * 3 + k] + normals[b * 3 + k]);

        const length = Math.hypot(...n) || 1;

        for (let k = 0; k < 3; k++) {

            points.push((points[a * 3 + k] + points[b * 3 + k]) / 2);
            normals.push(n[k] / length);
        }

        middles.set(key, index);

        return index;
    };

    /** Points from a to b, both included. */
    const chain = (a: number, b: number): number[] => {

        if (!isLong(a, b)) return [a, b];

        const m = middle(a, b);

        return [...chain(a, m), ...chain(m, b).slice(1)];
    };

    const cut = (face: number, a: number, b: number, c: number): void => {

        const sides = [isLong(a, b), isLong(b, c), isLong(c, a)];

        const count = sides.filter(Boolean).length;

        if (!count) {

            triangles.push(a, b, c);
            faceOf.push(face);

            return;
        }

        if (count === 3) {

            const m = middle(a, b),
                n = middle(b, c),
                o = middle(c, a);

            cut(face, a, m, o);
            cut(face, m, b, n);
            cut(face, o, n, c);

            return cut(face, m, n, o);
        }

        // Turned so that the ladder stands on a short side and climbs to the corner across from it.
        const short = sides.indexOf(false);

        const [left, right, top] = [[a, b, c], [b, c, a], [c, a, b]][short]; // prettier-ignore

        const up = chain(left, top),
            down = chain(top, right).reverse();

        let i = 0,
            j = 0;

        while (i + 1 < up.length || j + 1 < down.length) {

            if (up[i] === down[j]) break;

            const canLeft = i + 1 < up.length && up[i + 1] !== down[j],
                canRight = j + 1 < down.length && down[j + 1] !== up[i];

            if (!canLeft && !canRight) break;

            const isLeft = canLeft && (!canRight || long(up[i + 1], down[j]) <= long(up[i], down[j + 1]));

            if (isLeft) triangles.push(up[i], down[j], up[++i]);
            else triangles.push(up[i], down[j], down[++j]);
            faceOf.push(face);
        }
    };

    for (let t = 0; t < surface.faceOf.length; t++) cut(surface.faceOf[t], start[t * 3], start[t * 3 + 1], start[t * 3 + 2]);

    if (points.length / 3 > limit && triangles.length > start.length) return refine(surface, edge * 1.4, limit);

    turnEdges(points, triangles, faceOf);

    return { points: Float64Array.from(points), normals: Float64Array.from(normals), triangles: Uint32Array.from(triangles), faceOf: Uint32Array.from(faceOf) };
}

/** The middle of an edge, as a name. Two faces that meet at an edge have points of their own there, but the same name for it. */
export const nameEdge = (points: Float64Array, a: number, b: number) => [0, 1, 2].map((k) => ((points[a * 3 + k] + points[b * 3 + k]) / 2).toFixed(5)).join(' ');

/** Cuts the named edges of a skin in half. New points come after the old ones. */
export function halve({ points, normals, triangles, faceOf }: Skin, named: Set<string>): Skin {

    const at = [...points],
        out = [...normals];

    const cut: number[] = [],
        owners: number[] = [];

    const middles = new Map<string, number>();

    const middle = (a: number, b: number) => {

        if (!named.has(nameEdge(points, a, b))) return -1;

        const key = Math.min(a, b) + ' ' + Math.max(a, b);

        const known = middles.get(key);

        if (known !== undefined) return known;

        const normal = [0, 1, 2].map((k) => normals[a * 3 + k] + normals[b * 3 + k]);

        const length = Math.hypot(...normal) || 1;

        middles.set(key, at.length / 3);

        for (let k = 0; k < 3; k++) at.push((points[a * 3 + k] + points[b * 3 + k]) / 2);
        out.push(...normal.map((v) => v / length));

        return at.length / 3 - 1;
    };

    const gap = (a: number, b: number) => Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 1] - at[b * 3 + 1], at[a * 3 + 2] - at[b * 3 + 2]);

    for (let t = 0; t < faceOf.length; t++) {

        const corners = [...triangles.subarray(t * 3, t * 3 + 3)];

        const halves = corners.map((a, e) => middle(a, corners[(e + 1) % 3]));

        const count = halves.filter((m) => m >= 0).length;

        // Turned so that the first edge is cut, and with two of them the second one too.
        const turn = count === 1 ? halves.findIndex((m) => m >= 0) : count === 2 ? (halves.indexOf(-1) + 1) % 3 : 0;

        const [a, b, c] = [0, 1, 2].map((e) => corners[(e + turn) % 3]);

        const [m, n, o] = [0, 1, 2].map((e) => halves[(e + turn) % 3]);

        const parts =
            count === 0
                ? [a, b, c]
                : count === 1
                  ? [a, m, c, m, b, c]
                  : count === 3
                    ? [a, m, o, m, b, n, o, n, c, m, n, o]
                    : gap(a, n) < gap(m, c)
                      ? [m, b, n, a, m, n, a, n, c]
                      : [m, b, n, a, m, c, m, n, c];

        cut.push(...parts);

        for (let i = 0; i < parts.length; i += 3) owners.push(faceOf[t]);
    }

    return { points: Float64Array.from(at), normals: Float64Array.from(out), triangles: Uint32Array.from(cut), faceOf: Uint32Array.from(owners) };
}
