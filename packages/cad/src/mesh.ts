import type { MeshData, Transform } from '@repo/types';

/** Row-major 3 × 4 matrix from part space in metres to world space in millimetres. */
export type Placement = readonly number[];

export function placement({ position, rotation: { x, y, z, w } }: Transform): Placement {

    const k = 2000;

    return [
        1000 - k * (y * y + z * z),
        k * (x * y - z * w),
        k * (x * z + y * w),
        position.x * 1000,
        k * (x * y + z * w),
        1000 - k * (x * x + z * z),
        k * (y * z - x * w),
        position.y * 1000,
        k * (x * z - y * w),
        k * (y * z + x * w),
        1000 - k * (x * x + y * y),
        position.z * 1000,
    ];
}

/** A mesh as flat arrays, shared by every part that reuses the geometry. */
export interface FlatMesh {
    points: Float64Array;
    faces: Uint32Array;
    /** Encloses a volume, so inside and outside are defined. */
    closed: boolean;
    /** Triangles wind clockwise seen from outside. */
    inverted: boolean;
}

export function flatten({ vertices, triangles }: MeshData): FlatMesh {

    const points = new Float64Array(vertices.length * 3);

    const faces = new Uint32Array(triangles.length * 3);

    vertices.forEach(({ x, y, z }, i) => points.set([x, y, z], i * 3));
    triangles.forEach((face, i) => faces.set(face, i * 3));

    // Area vectors of a closed surface cancel out. The signed volume gives its winding.
    let volume = 0,
        area = 0,
        sumX = 0,
        sumY = 0,
        sumZ = 0;

    for (let i = 0; i < faces.length; i += 3) {

        const a = faces[i] * 3,
            b = faces[i + 1] * 3,
            c = faces[i + 2] * 3;

        const ux = points[b] - points[a],
            uy = points[b + 1] - points[a + 1],
            uz = points[b + 2] - points[a + 2];

        const vx = points[c] - points[a],
            vy = points[c + 1] - points[a + 1],
            vz = points[c + 2] - points[a + 2];

        const nx = uy * vz - uz * vy,
            ny = uz * vx - ux * vz,
            nz = ux * vy - uy * vx;

        area += Math.hypot(nx, ny, nz);
        sumX += nx;
        sumY += ny;
        sumZ += nz;
        volume += nx * points[a] + ny * points[a + 1] + nz * points[a + 2];
    }

    const closed = area > 0 && Math.hypot(sumX, sumY, sumZ) < area * 1e-3 && Math.abs(volume) > area ** 1.5 * 1e-9;

    return { points, faces, closed, inverted: closed && volume < 0 };
}

/** Vertex coordinates in world millimetres. */
export function place(points: Float64Array, m: Placement): Float64Array {

    const placed = new Float64Array(points.length);

    for (let i = 0; i < points.length; i += 3) {

        const x = points[i],
            y = points[i + 1],
            z = points[i + 2];

        placed[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
        placed[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
        placed[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }

    return placed;
}

const SMOOTH_COS = Math.cos((35 * Math.PI) / 180);

// The kernel meshes every CAD face with its own vertices, so a sharp edge has two sets of them. A
// round face that closes on itself has two sets along its seam as well, and those belong together.
function closeSeams({ points, faces }: FlatMesh): Uint32Array {

    const count = points.length / 3;

    const owner = Uint32Array.from({ length: count }, (_, i) => i);

    function face(v: number) {

        while (owner[v] !== v) {

            owner[v] = owner[owner[v]];
            v = owner[v];
        }

        return v;
    }

    for (let i = 0; i < faces.length; i += 3) {

        owner[face(faces[i + 1])] = face(faces[i]);
        owner[face(faces[i + 2])] = face(faces[i]);
    }

    let size = 16;

    while (size < count * 2) size *= 2;

    const table = new Int32Array(size).fill(-1);

    // Adding 0 turns -0 into 0, which has other bits.
    const bits = new Int32Array(points.map((value) => value + 0).buffer);

    const first = new Uint32Array(count);

    for (let v = 0; v < count; v++) {

        const root = face(v);

        let hash = root;

        for (let k = 0; k < 6; k++) hash = Math.imul(hash ^ bits[v * 6 + k], 0x5bd1e995) ^ (hash >>> 15);

        let slot = hash & (size - 1);

        for (; table[slot] >= 0; slot = (slot + 1) & (size - 1)) {

            const u = table[slot];

            if (face(u) === root && points[u * 3] === points[v * 3] && points[u * 3 + 1] === points[v * 3 + 1] && points[u * 3 + 2] === points[v * 3 + 2]) break;
        }

        if (table[slot] < 0) table[slot] = v;
        first[v] = table[slot];
    }

    return faces.map((v) => first[v]);
}

/** Unit normal per triangle corner in part space, pointing out and smooth over curved faces. */
export function cornerNormals(mesh: FlatMesh) {

    const { points, inverted } = mesh;

    const faces = closeSeams(mesh);

    const count = faces.length / 3;

    const flat = new Float64Array(count * 3);

    // Corners weigh by their angle, so it does not matter how a face was split into triangles.
    const angles = new Float64Array(count * 3);

    const edge = (from: number, to: number) => [points[to] - points[from], points[to + 1] - points[from + 1], points[to + 2] - points[from + 2]] as const;

    for (let t = 0; t < count; t++) {

        const a = faces[t * 3] * 3,
            b = faces[t * 3 + 1] * 3,
            c = faces[t * 3 + 2] * 3;

        const [ux, uy, uz] = edge(a, b),
            [vx, vy, vz] = edge(a, c),
            [wx, wy, wz] = edge(b, c);

        const nx = uy * vz - uz * vy,
            ny = uz * vx - ux * vz,
            nz = ux * vy - uy * vx;

        const length = Math.hypot(nx, ny, nz) * (inverted ? -1 : 1);

        // Rounding decides where a sliver faces, so it has no say.
        if (Math.abs(length) <= 1e-6 * Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz)) continue;
        flat[t * 3] = nx / length;
        flat[t * 3 + 1] = ny / length;
        flat[t * 3 + 2] = nz / length;

        const twice = Math.abs(length);

        angles[t * 3] = Math.atan2(twice, ux * vx + uy * vy + uz * vz);
        angles[t * 3 + 1] = Math.atan2(twice, -(ux * wx + uy * wy + uz * wz));
        angles[t * 3 + 2] = Math.PI - angles[t * 3] - angles[t * 3 + 1];
    }

    // Corners around each vertex, as offsets into one list.
    const starts = new Uint32Array(points.length / 3 + 1);

    for (const vertex of faces) starts[vertex + 1]++;

    for (let v = 1; v < starts.length; v++) starts[v] += starts[v - 1];

    const next = starts.slice();

    const around = new Uint32Array(faces.length);

    faces.forEach((vertex, corner) => {

        around[next[vertex]++] = corner;
    });

    const normals = new Float32Array(faces.length * 3);

    // Whether a neighbour turned the normal away from that of the triangle.
    const turned = new Uint8Array(faces.length);

    for (let corner = 0; corner < faces.length; corner++) {

        const t = Math.floor(corner / 3) * 3,
            v = faces[corner];

        const tx = flat[t],
            ty = flat[t + 1],
            tz = flat[t + 2];

        let x = tx * angles[corner],
            y = ty * angles[corner],
            z = tz * angles[corner];

        // A fan of hundreds of triangles is the centre of a flat disc and needs no smoothing.
        if (starts[v + 1] - starts[v] <= 64) {

            for (let k = starts[v]; k < starts[v + 1]; k++) {

                const other = around[k];

                const u = Math.floor(other / 3) * 3;

                const same = tx * flat[u] + ty * flat[u + 1] + tz * flat[u + 2];

                if (u === t || same < SMOOTH_COS) continue;

                if (same < 1 - 1e-7) turned[corner] = 1;
                x += flat[u] * angles[other];
                y += flat[u + 1] * angles[other];
                z += flat[u + 2] * angles[other];
            }
        }

        const length = Math.hypot(x, y, z) || 1;

        normals.set([x / length, y / length, z / length], corner * 3);
    }

    // Where a round face ends, its last corners see no neighbour. An arc is symmetric, so they
    // mirror the normal at the other end of their triangle.
    for (let corner = 0; corner < faces.length; corner++) {

        if (turned[corner]) continue;

        const t = Math.floor(corner / 3) * 3;

        for (let other = t; other < t + 3; other++) {

            if (!turned[other]) continue;

            const [ex, ey, ez] = edge(faces[other] * 3, faces[corner] * 3);

            const n = [normals[other * 3], normals[other * 3 + 1], normals[other * 3 + 2]];

            const bend = Math.abs(n[0] * ex + n[1] * ey + n[2] * ez) / (Math.hypot(ex, ey, ez) || 1);

            const along = 2 * (n[0] * flat[t] + n[1] * flat[t + 1] + n[2] * flat[t + 2]);

            // No bend between the two: they lie on the same straight line of the face.
            normals.set(bend < 1e-4 ? n : [along * flat[t] - n[0], along * flat[t + 1] - n[1], along * flat[t + 2] - n[2]], corner * 3);

            if (bend >= 1e-4) break;
        }
    }

    return normals;
}
