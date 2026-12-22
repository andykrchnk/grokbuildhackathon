import type { Vector3 } from '@repo/types';

// Where marks stand on a part and what they stand on. Everything here works on the mesh of the
// part itself or on the one that comes with an answer, in the units of that mesh.

/** A surface made of triangles, with the number of the CAD face that each belongs to. */
export interface Skin {
    position: ArrayLike<number>;
    triangles: ArrayLike<number>;
    faces: ArrayLike<number>;
}

/** A point on a skin: its triangle and the share that each corner has in it. */
export interface Spot {
    triangle: number;
    shares: [number, number, number];
    at: Vector3;
    /** Which way the surface looks there, away from the material. */
    normal: Vector3;
}

export interface FaceShape {
    center: Vector3;
    /** Which way a flat face looks. */
    normal?: Vector3;
    /** Middle line of a hole or a shaft that is round all the way. */
    axis?: Vector3;
    /** Half of its length along the axis. */
    half: number;
    radius: number;
}

const vector = (x: number, y: number, z: number): Vector3 => ({ x, y, z });

const minus = (a: Vector3, b: Vector3) => vector(a.x - b.x, a.y - b.y, a.z - b.z);

const plus = (a: Vector3, b: Vector3, by = 1) => vector(a.x + b.x * by, a.y + b.y * by, a.z + b.z * by);

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

const cross = (a: Vector3, b: Vector3) => vector(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);

export function unit(a: Vector3): Vector3 {

    const size = Math.hypot(a.x, a.y, a.z) || 1;

    return vector(a.x / size, a.y / size, a.z / size);
}

const pointOf = (values: ArrayLike<number>, i: number) => vector(values[i * 3], values[i * 3 + 1], values[i * 3 + 2]);

function cornersOf({ position, triangles }: Skin, triangle: number): [Vector3, Vector3, Vector3] {

    const t = triangle * 3;

    return [pointOf(position, triangles[t]), pointOf(position, triangles[t + 1]), pointOf(position, triangles[t + 2])];
}

/** Twice the area of a triangle along its normal. */
const spanOf = ([a, b, c]: [Vector3, Vector3, Vector3]) => cross(minus(b, a), minus(c, a));

/** Numbers the CAD faces of a mesh: the mesher shares points inside a face and never across faces. */
export function findFaces(points: number, triangles: ArrayLike<number>): Uint32Array<ArrayBuffer> {

    const parent = Uint32Array.from({ length: points }, (_, i) => i);

    const root = (i: number) => {

        while (parent[i] !== i) {

            parent[i] = parent[parent[i]];
            i = parent[i];
        }

        return i;
    };

    for (let t = 0; t < triangles.length; t += 3) {

        const a = root(triangles[t]);

        parent[root(triangles[t + 1])] = a;
        parent[root(triangles[t + 2])] = a;
    }

    const numbers = new Map<number, number>();

    return Uint32Array.from({ length: triangles.length / 3 }, (_, t) => {

        const face = root(triangles[t * 3]);

        const number = numbers.get(face) ?? numbers.size;

        numbers.set(face, number);

        return number;
    });
}

/** Shares of the corners in the point of a triangle that is nearest to `p` (Ericson, Real-Time Collision Detection). */
function nearestShares(p: Vector3, a: Vector3, b: Vector3, c: Vector3): [number, number, number] {

    const ab = minus(b, a),
        ac = minus(c, a),
        ap = minus(p, a);

    const d1 = dot(ab, ap),
        d2 = dot(ac, ap);

    if (d1 <= 0 && d2 <= 0) return [1, 0, 0];

    const bp = minus(p, b);

    const d3 = dot(ab, bp),
        d4 = dot(ac, bp);

    if (d3 >= 0 && d4 <= d3) return [0, 1, 0];

    const vc = d1 * d4 - d3 * d2;

    if (vc <= 0 && d1 >= 0 && d3 <= 0) return [1 - d1 / (d1 - d3), d1 / (d1 - d3), 0];

    const cp = minus(p, c);

    const d5 = dot(ab, cp),
        d6 = dot(ac, cp);

    if (d6 >= 0 && d5 <= d6) return [0, 0, 1];

    const vb = d5 * d2 - d1 * d6;

    if (vb <= 0 && d2 >= 0 && d6 <= 0) return [1 - d2 / (d2 - d6), 0, d2 / (d2 - d6)];

    const va = d3 * d6 - d5 * d4;

    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {

        const w = (d4 - d3) / (d4 - d3 + (d5 - d6));

        return [0, 1 - w, w];
    }

    const sum = va + vb + vc;

    // A triangle without an area has no inside.
    if (sum === 0) return [1, 0, 0];

    return [va / sum, vb / sum, vc / sum];
}

/** Mixes a value that every point of a mesh has, one or three numbers each. */
export function mixAt({ triangles }: Skin, { triangle, shares }: Pick<Spot, 'triangle' | 'shares'>, values: ArrayLike<number>) {

    const [a, b, c] = [0, 1, 2].map((k) => triangles[triangle * 3 + k]);

    return shares[0] * values[a] + shares[1] * values[b] + shares[2] * values[c];
}

export function moveAt({ triangles }: Skin, { triangle, shares }: Pick<Spot, 'triangle' | 'shares'>, move: ArrayLike<number>): Vector3 {

    return [0, 1, 2].reduce((sum, k) => plus(sum, pointOf(move, triangles[triangle * 3 + k]), shares[k]), vector(0, 0, 0));
}

/** The point of the skin nearest to `point`. */
export function nearestSpot(skin: Skin, point: Vector3): Spot | undefined {

    const { position, triangles } = skin;

    const { x, y, z } = point;

    let best = Infinity,
        found: Omit<Spot, 'normal'> | undefined;

    for (let t = 0; t < triangles.length; t += 3) {

        const a = triangles[t] * 3,
            b = triangles[t + 1] * 3,
            c = triangles[t + 2] * 3;

        // Most triangles are farther away along one axis alone than the best one so far.
        if (
            Math.min(position[a], position[b], position[c]) - x > best ||
            x - Math.max(position[a], position[b], position[c]) > best ||
            Math.min(position[a + 1], position[b + 1], position[c + 1]) - y > best ||
            y - Math.max(position[a + 1], position[b + 1], position[c + 1]) > best ||
            Math.min(position[a + 2], position[b + 2], position[c + 2]) - z > best ||
            z - Math.max(position[a + 2], position[b + 2], position[c + 2]) > best
        )
            continue;

        const corners = cornersOf(skin, t / 3);

        const shares = nearestShares(point, ...corners);

        const at = corners.reduce((sum, corner, k) => plus(sum, corner, shares[k]), vector(0, 0, 0));

        const away = minus(at, point);

        const distance = Math.hypot(away.x, away.y, away.z);

        if (distance >= best) continue;

        best = distance;
        found = { triangle: t / 3, shares, at };
    }

    return found && { ...found, normal: unit(spanOf(cornersOf(skin, found.triangle))) };
}

/** Middle of a face, and its normal or its axis when it has one. */
export function describeFace(skin: Skin, face: number): FaceShape {

    const { position, triangles, faces } = skin;

    let total = 0,
        middle = vector(0, 0, 0),
        sum = vector(0, 0, 0);

    // How the normals spread: xx, yy, zz, xy, xz, yz, weighted by area.
    const spread = [0, 0, 0, 0, 0, 0];

    const own: number[] = [];

    for (let t = 0; t < faces.length; t++) {

        if (faces[t] !== face) continue;
        own.push(t);

        const corners = cornersOf(skin, t);

        const span = spanOf(corners);

        const area = Math.hypot(span.x, span.y, span.z);

        if (area === 0) continue;

        const n = vector(span.x / area, span.y / area, span.z / area);

        total += area;
        middle = corners.reduce((at, corner) => plus(at, corner, area / 3), middle);
        sum = plus(sum, span);
        [n.x * n.x, n.y * n.y, n.z * n.z, n.x * n.y, n.x * n.z, n.y * n.z].forEach((value, i) => (spread[i] += value * area));
    }

    if (total === 0) return { center: vector(0, 0, 0), half: 0, radius: 0 };

    const center = vector(middle.x / total, middle.y / total, middle.z / total);

    const even = Math.hypot(sum.x, sum.y, sum.z) / total;

    // The farthest that the face reaches from a line through its middle, and along it.
    const reach = (axis: Vector3) => {

        let half = 0,
            radius = 0;

        for (const t of own)
            for (let k = 0; k < 3; k++) {

                const off = minus(pointOf(position, triangles[t * 3 + k]), center);

                const along = dot(off, axis);

                half = Math.max(half, Math.abs(along));
                radius = Math.max(radius, Math.sqrt(Math.max(0, dot(off, off) - along * along)));
            }

        return { half, radius };
    };

    if (even > 0.9995) {

        const normal = unit(sum);

        return { center, normal, half: 0, radius: reach(normal).radius };
    }

    // Normals all around cancel out. The axis is the one direction none of them has a part in.
    if (even < 0.1) {

        const [xx, yy, zz, xy, xz, yz] = spread.map((value) => value / total);

        const rows = [vector(xx, xy, xz), vector(xy, yy, yz), vector(xz, yz, zz)];

        const axis = [cross(rows[0], rows[1]), cross(rows[1], rows[2]), cross(rows[2], rows[0])].reduce((a, b) => (dot(a, a) >= dot(b, b) ? a : b));

        if (dot(axis, axis) > 1e-6) {

            const line = unit(axis);

            const along = rows.reduce((value, row, i) => value + dot(row, line) * [line.x, line.y, line.z][i], 0);

            if (along < 0.01) return { center, axis: line, ...reach(line) };
        }
    }

    return { center, half: 0, radius: 0 };
}

/** The part of the numbers 1, 2, 3 … that fills a range evenly in any order. */
function halton(i: number, base: number) {

    let share = 0,
        step = 1 / base;

    for (let n = i; n > 0; n = Math.floor(n / base)) {

        share += (n % base) * step;
        step /= base;
    }

    return share;
}

/** Points spread evenly over a face, for a field of small arrows. */
export function spreadSpots(skin: Skin, face: number, count: number): Spot[] {

    const own: { t: number; until: number }[] = [];

    let total = 0;

    for (let t = 0; t < skin.faces.length; t++) {

        if (skin.faces[t] !== face) continue;

        const span = spanOf(cornersOf(skin, t));

        total += Math.hypot(span.x, span.y, span.z);
        own.push({ t, until: total });
    }

    if (total === 0) return [];

    const candidates = Array.from({ length: count * 16 }, (_, i): Spot => {

        const wanted = ((i + 0.5) / (count * 16)) * total;

        const triangle = (own.find(({ until }) => until >= wanted) ?? own[own.length - 1]).t;

        let u = halton(i + 1, 2),
            v = halton(i + 1, 3);

        if (u + v > 1) [u, v] = [1 - u, 1 - v];

        const corners = cornersOf(skin, triangle);

        const shares: [number, number, number] = [1 - u - v, u, v];

        return { triangle, shares, at: corners.reduce((sum, corner, k) => plus(sum, corner, shares[k]), vector(0, 0, 0)), normal: unit(spanOf(corners)) };
    });

    // Every next one is the candidate farthest from all before it.
    const away = candidates.map(() => Infinity);

    const chosen: Spot[] = [];

    let next = 0;

    while (chosen.length < Math.min(count, candidates.length)) {

        const { at } = candidates[next];

        chosen.push(candidates[next]);

        candidates.forEach((candidate, i) => {

            const off = minus(candidate.at, at);

            away[i] = Math.min(away[i], dot(off, off));
        });

        next = away.indexOf(Math.max(...away));
    }

    return chosen;
}

/** Sides of triangles that only one triangle of the same face has, as pairs of points: the borders of the faces. */
function borders({ triangles, faces }: Skin, belongs: (face: number) => boolean) {

    const sides = new Map<number, { a: number; b: number; triangle: number } | null>();

    for (let t = 0; t < triangles.length; t += 3) {

        if (!belongs(faces[t / 3])) continue;

        for (let k = 0; k < 3; k++) {

            const a = triangles[t + k],
                b = triangles[t + ((k + 1) % 3)];

            const key = Math.min(a, b) * 0x4000000 + Math.max(a, b);

            sides.set(key, sides.has(key) ? null : { a, b, triangle: t / 3 });
        }
    }

    return [...sides.values()].filter((side) => side !== null);
}

/** The outline of some faces, as pairs of points. */
export function outlineFaces(skin: Skin, faces: readonly number[]): Uint32Array<ArrayBuffer> {

    return Uint32Array.from(borders(skin, (face) => faces.includes(face)).flatMap(({ a, b }) => [a, b]));
}

/** Faces that meet at less than this run into each other without an edge. */
const SMOOTH = Math.cos((20 * Math.PI) / 180);

/** The edges a CAD tool draws, as pairs of points of the mesh, so that they can bend with it. */
export function outlineSkin(skin: Skin): Uint32Array<ArrayBuffer> {

    const { position } = skin;

    // Faces have their own points along a common edge, in exactly the same places.
    const ids = new Map<string, number>();

    const placeOf = (i: number) => {

        const key = position[i * 3] + ' ' + position[i * 3 + 1] + ' ' + position[i * 3 + 2];

        const id = ids.get(key) ?? ids.size;

        ids.set(key, id);

        return id;
    };

    const open = new Map<number, number>();

    const lines: number[] = [];

    for (const { a, b, triangle } of borders(skin, () => true)) {

        const [p, q] = [placeOf(a), placeOf(b)];

        const key = Math.min(p, q) * 0x4000000 + Math.max(p, q);

        const other = open.get(key);

        if (other === undefined) {

            open.set(key, triangle);
            continue;
        }

        const [n, m] = [triangle, other].map((t) => unit(spanOf(cornersOf(skin, t))));

        if (dot(n, m) <= SMOOTH) lines.push(a, b);
    }

    return Uint32Array.from(lines);
}

/** Whether something of the part stands between a point on it and a place far away in a direction. */
export function isCovered(skin: Skin, from: Vector3, way: Vector3) {

    const { position, triangles } = skin;

    const { x: dx, y: dy, z: dz } = way;

    // Möller and Trumbore, without a single object: this runs over every triangle.
    for (let t = 0; t < triangles.length; t += 3) {

        const a = triangles[t] * 3,
            b = triangles[t + 1] * 3,
            c = triangles[t + 2] * 3;

        const ux = position[b] - position[a],
            uy = position[b + 1] - position[a + 1],
            uz = position[b + 2] - position[a + 2],
            vx = position[c] - position[a],
            vy = position[c + 1] - position[a + 1],
            vz = position[c + 2] - position[a + 2];

        const px = dy * vz - dz * vy,
            py = dz * vx - dx * vz,
            pz = dx * vy - dy * vx;

        const det = ux * px + uy * py + uz * pz;

        if (det === 0) continue;

        const sx = from.x - position[a],
            sy = from.y - position[a + 1],
            sz = from.z - position[a + 2];

        const u = (sx * px + sy * py + sz * pz) / det;

        if (u < 0 || u > 1) continue;

        const qx = sy * uz - sz * uy,
            qy = sz * ux - sx * uz,
            qz = sx * uy - sy * ux;

        const v = (dx * qx + dy * qy + dz * qz) / det;

        if (v < 0 || u + v > 1) continue;

        if ((vx * qx + vy * qy + vz * qz) / det > 0) return true;
    }

    return false;
}

/** The way out of the material around a point: all the surface within `radius` has a say, so a corner is seen from its middle. */
export function outwardAt(skin: Skin, point: Vector3, radius: number): Vector3 {

    let sum = vector(0, 0, 0);

    for (let t = 0; t < skin.triangles.length / 3; t++) {

        const corners = cornersOf(skin, t);

        const off = minus(
            corners.reduce((at, corner) => plus(at, corner, 1 / 3), vector(0, 0, 0)),
            point,
        );

        const distance = Math.hypot(off.x, off.y, off.z);

        if (distance < radius) sum = plus(sum, spanOf(corners), 1 - distance / radius);
    }

    const size = Math.hypot(sum.x, sum.y, sum.z);

    // A thin wall looks both ways at once, and a coarse mesh has nothing that near.
    return size > 0 ? unit(sum) : (nearestSpot(skin, point)?.normal ?? vector(0, 1, 0));
}

/** Share of the way from looking straight at a surface to looking along it. */
const TILTS = [0.7, 0.4, 0.15, 0];

/**
 * From where to look at a point of the part: from outside, tilted towards `now`, the direction
 * the viewer already looks from, and past whatever part of the part would stand in the way.
 */
export function lookFrom(skin: Skin, point: Vector3, now: Vector3, size: number): Vector3 {

    const out = outwardAt(skin, point, size * 0.08);

    const flat = plus(now, out, -dot(now, out));

    // Looking straight at it from the front or from behind leaves no side to prefer.
    const aside = unit(Math.hypot(flat.x, flat.y, flat.z) > 0.05 ? flat : cross(out, Math.abs(out.y) < 0.9 ? vector(0, 1, 0) : vector(1, 0, 0)));

    const beside = cross(out, aside);

    // A hair off the surface, so that the triangle the point lies on does not hide it.
    const from = plus(point, out, size * 0.004);

    for (const tilt of TILTS)
        for (const turn of tilt ? [0, 0.7, -0.7, 1.5, -1.5, 2.4, -2.4, Math.PI] : [0]) {

            const side = plus(vector(aside.x * Math.cos(turn), aside.y * Math.cos(turn), aside.z * Math.cos(turn)), beside, Math.sin(turn));

            const way = unit(plus(out, side, tilt));

            if (!isCovered(skin, from, way)) return way;
        }

    return out;
}

/** The place on the unbent part that a hit on the bent one belongs to. `move` is drawn `by` times. */
export function spotIn(skin: Skin, triangle: number, point: Vector3, move?: ArrayLike<number>, by = 0): Spot {

    const straight = cornersOf(skin, triangle);

    const bent = move ? (straight.map((corner, k) => plus(corner, pointOf(move, skin.triangles[triangle * 3 + k]), by)) as typeof straight) : straight;

    const shares = nearestShares(point, ...bent);

    return { triangle, shares, at: straight.reduce((sum, corner, k) => plus(sum, corner, shares[k]), vector(0, 0, 0)), normal: unit(spanOf(straight)) };
}
