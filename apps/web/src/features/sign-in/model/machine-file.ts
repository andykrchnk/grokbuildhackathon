import type { Material } from '@repo/types';

// A design as `scripts/pack-machine.mjs` writes it: gzip over the length of a JSON head, the head, the recorded
// poses and then the points and triangles of one part after the other. Points are steps of 16 bits inside
// the part's own box. Both lists hold differences, each from the value before it.

interface Pose {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number; w: number };
}

interface PartHead {
    id: string;
    material: Material;
    transform: Pose;
    min: [number, number, number];
    size: number;
    vertices: number;
    triangles: number;
}

interface Head {
    parts: PartHead[];
    replay?: { rate: number; frames: number };
}

export interface MachinePart {
    id: string;
    material: Material;
    transform: Pose;
    /** In metres, three numbers per point. */
    positions: Float32Array;
    index: Uint32Array;
}

/** What a simulation recorded: position and quaternion of every part, `rate` times a second. */
export interface Replay {
    rate: number;
    frames: number;
    poses: Float32Array;
}

export interface Machine {
    parts: MachinePart[];
    replay?: Replay;
}

/** Position and quaternion. */
export const POSE = 7;

const STEPS = 65_535;

export function readMachine(buffer: ArrayBuffer): Machine {

    const length = new DataView(buffer).getUint32(0, true);

    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as Head;

    let at = 4 + length;

    let replay: Replay | undefined;

    if (head.replay) {

        const poses = new Float32Array(buffer, at, head.replay.frames * head.parts.length * POSE);

        replay = { ...head.replay, poses };
        at += poses.byteLength;
    }

    function take(count: number) {

        const values = new Uint16Array(buffer, at, count);

        at += values.byteLength;

        return values;
    }

    const parts = head.parts.map(({ min, size, vertices, triangles, ...part }): MachinePart => {

        const points = take(vertices * 3);

        const positions = new Float32Array(vertices * 3);

        for (let axis = 0; axis < 3; axis++) {

            for (let i = 0, value = 0; i < vertices; i++) {

                value = (value + points[axis * vertices + i]) & STEPS;
                positions[i * 3 + axis] = min[axis] + (value / STEPS) * size;
            }
        }

        const steps = take(triangles * 3);

        const index = new Uint32Array(steps.length);

        for (let i = 0, value = 0; i < steps.length; i++) {

            value = (value + steps[i]) & STEPS;
            index[i] = value;
        }

        return { ...part, positions, index };
    });

    return { parts, replay };
}

/** Fetches a packed design. Fails in browsers that cannot unpack it, and then the still picture stays. */
export async function loadMachine(url: string, signal?: AbortSignal): Promise<Machine> {

    const response = await fetch(url, { signal });

    if (!response.ok || !response.body) throw new Error('The machine did not load.');

    return readMachine(await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
