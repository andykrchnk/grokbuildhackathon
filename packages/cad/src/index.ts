import { DesignFormatError, NotImplementedError, type Collider, type DesignSource, type MeshData, type Transform } from '@repo/types';

import { inspectDesign } from './inspection.ts';
import { validateSource } from './source.ts';
import { initialize, compileDesign, generateMesh, type CadRuntime, type StepPart } from './runtime.ts';

export type { CadRuntime, KeptSolids, StepPart } from './runtime.ts';
export { $$measure, type Clearance, type ClearanceOptions, type PartDistance } from './measure.ts';
export { memoryOfServer } from './memory.ts';
export { recipes, type Recipe } from './recipes.ts';
export { $$cadReference } from './reference.ts';
export { $$render, type RenderedSheet, type RenderOptions, type RenderView } from './render.ts';
export { createSlots } from './slots.ts';
export interface CadShape {
    readonly handle: unique symbol;
}
export interface DesignInspection {
    partIds: string[];
    jointIds: string[];
    warnings: string[];
}

function generateCollider(shape: CadShape): Collider {

    throw new NotImplementedError('Collider generation');
}

// The runner's stdout limit is 12 MiB of JSON, so base64 caps the file itself near 9 MiB.
const MAX_STEP_BASE64 = 12 * 1024 * 1024;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// STEP files open with this marker (ISO 10303-21 clear-text encoding).
const STEP_HEADER = 'ISO-10303-21;';

// Parts without a material colour; replicad would otherwise paint them red.
const NEUTRAL = '#bac6d5';

/** Replicad writes color values as linear light, which makes a screen color come out too pale. */
function linear(color: string) {

    const channel = (from: number) => {

        const value = parseInt(color.slice(from, from + 2), 16) / 255;

        const light = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

        return Math.round(light * 255)
            .toString(16)
            .padStart(2, '0');
    };

    return '#' + channel(1) + channel(3) + channel(5);
}

/** Builds the design in the CAD sandbox and returns one STEP assembly in millimetres, every part placed and named. */
async function toSTEP(runtime: CadRuntime, input: DesignSource, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {

    const { assembly, design } = validateSource(input);

    if (assembly.parts.length > 256) throw new DesignFormatError('STEP export supports up to 256 parts.');

    const keys: string[] = [];

    for (const { geometry } of assembly.parts) {

        if (!keys.includes(geometry)) keys.push(geometry);
    }

    const step: StepPart[] = assembly.parts.map(({ geometry, name, material, transform: { position, rotation } }) => ({
        geometry,
        name,
        color: linear(material.color ?? NEUTRAL),
        position: { x: position.x * 1000, y: position.y * 1000, z: position.z * 1000 },
        rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    }));

    const raw = await runtime.run(design, keys, signal, { step });

    const encoded = raw && typeof raw === 'object' && 'step' in raw ? raw.step : undefined;

    if (typeof encoded !== 'string' || !encoded.length || encoded.length > MAX_STEP_BASE64 || encoded.length % 4 || !BASE64.test(encoded))
        throw new DesignFormatError('CAD returned an invalid STEP file.');

    const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));

    if (new TextDecoder().decode(bytes.subarray(0, STEP_HEADER.length)) !== STEP_HEADER) throw new DesignFormatError('CAD returned an invalid STEP file.');

    return bytes;
}

// Rotates v by the unit quaternion q: v + 2w(q × v) + 2q × (q × v).
function rotate(v: { x: number; y: number; z: number }, q: Transform['rotation']) {

    const tx = 2 * (q.y * v.z - q.z * v.y);

    const ty = 2 * (q.z * v.x - q.x * v.z);

    const tz = 2 * (q.x * v.y - q.y * v.x);

    return { x: v.x + q.w * tx + (q.y * tz - q.z * ty), y: v.y + q.w * ty + (q.z * tx - q.x * tz), z: v.z + q.w * tz + (q.x * ty - q.y * tx) };
}

const STL_HEADER = 'Binary STL, millimetres';

/** One binary STL of every part in world position, in millimetres. Meshes are local and in metres. */
function toSTL(parts: { mesh: MeshData; transform: Transform }[]): Uint8Array<ArrayBuffer> {

    const count = parts.reduce((total, { mesh }) => total + mesh.triangles.length, 0);

    const bytes = new Uint8Array(84 + count * 50);

    const view = new DataView(bytes.buffer);

    bytes.set(new TextEncoder().encode(STL_HEADER));
    view.setUint32(80, count, true);

    let offset = 84;

    for (const { mesh, transform } of parts) {

        const { position, rotation } = transform;

        const world = mesh.vertices.map((vertex) => {

            const turned = rotate(vertex, rotation);

            return [(turned.x + position.x) * 1000, (turned.y + position.y) * 1000, (turned.z + position.z) * 1000] as const;
        });

        for (const [a, b, c] of mesh.triangles) {

            const p = world[a],
                q = world[b],
                r = world[c];

            const ux = q[0] - p[0],
                uy = q[1] - p[1],
                uz = q[2] - p[2];

            const vx = r[0] - p[0],
                vy = r[1] - p[1],
                vz = r[2] - p[2];

            const nx = uy * vz - uz * vy,
                ny = uz * vx - ux * vz,
                nz = ux * vy - uy * vx;

            // A degenerate triangle keeps a zero normal; slicers recompute it from the winding.
            const length = Math.hypot(nx, ny, nz) || 1;

            for (const value of [nx / length, ny / length, nz / length, ...p, ...q, ...r]) {

                view.setFloat32(offset, value, true);
                offset += 4;
            }

            // Attribute byte count stays 0.
            offset += 2;
        }
    }

    return bytes;
}

export const $$cad = { initialize, validateSource, compileDesign, inspectDesign } as const;
export const $$geometry = { generateMesh, generateCollider } as const;
export const $$cadExport = { toSTEP, toSTL } as const;
