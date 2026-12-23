import { inflateSync } from 'node:zlib';

import type { DesignPreview, DesignSource, MeshData, Transform } from '@repo/types';

/** Exact shapes and a PNG reader for the tests in this folder. All lengths in millimetres. */
type Point = readonly [number, number, number];

const steel = { name: 'Steel', density: 7850, friction: 0.3 };

export function at(x = 0, y = 0, z = 0, axis: Point = [0, 0, 1], degrees = 0): Transform {

    const half = (degrees * Math.PI) / 360;

    const [i, j, k] = axis.map((value) => value * Math.sin(half));

    return { position: { x: x / 1000, y: y / 1000, z: z / 1000 }, rotation: { x: i, y: j, z: k, w: Math.cos(half) } };
}

export function box(a: Point, b: Point): MeshData {

    const vertices = [a[2], b[2]].flatMap((z) => [a[1], b[1]].flatMap((y) => [a[0], b[0]].map((x) => ({ x: x / 1000, y: y / 1000, z: z / 1000 }))));

    const quads = [
        [0, 2, 3, 1],
        [4, 5, 7, 6],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 4, 6, 2],
        [1, 3, 7, 5],
    ];

    return {
        vertices,
        triangles: quads.flatMap(([p, q, r, s]): [number, number, number][] => [
            [p, q, r],
            [p, r, s],
        ]),
    };
}

/** Several solids in one mesh. */
export const joined = (...meshes: MeshData[]): MeshData => ({
    vertices: meshes.flatMap((mesh) => mesh.vertices),
    triangles: meshes.flatMap((mesh, i) => {

        const before = meshes.slice(0, i).reduce((sum, { vertices }) => sum + vertices.length, 0);

        return mesh.triangles.map(([a, b, c]): [number, number, number] => [a + before, b + before, c + before]);
    }),
});

/** A tube around Z, faceted like a CAD mesh: every face has its own vertices. Bore 0 gives a solid pin. */
export function tube(bore: number, radius: number, length: number, segments = 72): MeshData {

    const vertices: MeshData['vertices'] = [];

    const triangles: MeshData['triangles'] = [];

    // A band of quads between two circles, closed with a seam.
    function band([r0, z0]: readonly [number, number], [r1, z1]: readonly [number, number]) {

        const first = vertices.length;

        for (let i = 0; i <= segments; i++) {

            const angle = ((i % segments) * 2 * Math.PI) / segments;

            for (const [r, z] of [
                [r0, z0],
                [r1, z1],
            ])
                vertices.push({ x: (r * Math.cos(angle)) / 1000, y: (r * Math.sin(angle)) / 1000, z: z / 1000 });
        }

        for (let i = first; i < first + segments * 2; i += 2) triangles.push([i, i + 2, i + 3], [i, i + 3, i + 1]);
    }

    const half = length / 2;

    band([radius, -half], [radius, half]);
    band([radius, half], [bore, half]);
    band([bore, -half], [radius, -half]);

    if (bore) band([bore, half], [bore, -half]);

    return { vertices, triangles };
}

export function model(parts: Record<string, { mesh: MeshData; transform?: Transform; color?: string }>, joints: DesignPreview['joints'] = []): DesignPreview {

    return {
        assembly: { name: 'Test', groups: [] },
        joints,
        parts: Object.entries(parts).map(([id, { mesh, transform = at(), color }]) => ({
            id,
            name: id,
            motion: 'fixed' as const,
            material: color ? { ...steel, name: 'Test', color } : steel,
            transform,
            mesh,
        })),
    };
}

/** A design.ts with an assembly that places every returned key at the origin. */
export function source(design: string, keys: string[]): DesignSource {

    return {
        design,
        assembly: {
            version: 1,
            name: 'Test',
            joints: [],
            parts: keys.map((key) => ({ id: key, name: key, geometry: key, motion: 'fixed' as const, material: steel, transform: at() })),
        },
    };
}

export interface Picture {
    width: number;
    height: number;
    rgb: Uint8Array;
}

export function readPNG(png: Uint8Array): Picture {

    const file = Buffer.from(png);

    const width = file.readUInt32BE(16),
        height = file.readUInt32BE(20);

    const data: Buffer[] = [];

    for (let offset = 8; offset < file.length;) {

        const length = file.readUInt32BE(offset);

        if (file.toString('latin1', offset + 4, offset + 8) === 'IDAT') data.push(file.subarray(offset + 8, offset + 8 + length));
        offset += length + 12;
    }

    const rows = inflateSync(Buffer.concat(data)),
        stride = width * 3;

    const rgb = new Uint8Array(stride * height);

    // The encoder writes filter 0 (none) and 2 (up) only.
    for (let y = 0; y < height; y++)
        for (let x = 0; x < stride; x++) rgb[y * stride + x] = rows[y * (stride + 1) + 1 + x] + (rows[y * (stride + 1)] === 2 && y ? rgb[(y - 1) * stride + x] : 0);

    return { width, height, rgb };
}

/** Processor time this process has used, in milliseconds. Unlike a clock it does not grow while other programs keep the machine busy. */
export function cpuMs() {

    const { user, system } = process.cpuUsage();

    return (user + system) / 1000;
}
