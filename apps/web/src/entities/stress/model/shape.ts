import type { StressField, Vector3 } from '@repo/types';

/** The picture of a test, unpacked for the graphics card. Positions are in metres in the part's own frame, like its mesh. */
export interface StressShape {
    points: number;
    position: Float32Array<ArrayBuffer>;
    triangles: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
    /** MPa per point, with the loads as set. */
    stress: Float32Array<ArrayBuffer>;
    /** How far every point moves, in metres, with the loads as set. */
    move: Float32Array<ArrayBuffer>;
    /** Millimetres that every point moves, for colouring. */
    deflection: Float32Array<ArrayBuffer>;
    /** Number of the face of the part per triangle. */
    faces: Uint16Array<ArrayBuffer>;
    names: string[];
    reachMm: number;
}

function bytes(text: string) {

    const letters = atob(text);

    const out = new Uint8Array(letters.length);

    for (let i = 0; i < letters.length; i++) out[i] = letters.charCodeAt(i);

    return out.buffer;
}

export function unpackField(field: StressField): StressShape {

    const { points, low, span, peakMPa, reachMm, names } = field;

    const place = new Uint16Array(bytes(field.position)),
        push = new Int16Array(bytes(field.move)),
        share = new Uint16Array(bytes(field.stress));

    const start = [low.x, low.y, low.z],
        size = [span.x, span.y, span.z];

    const position = Float32Array.from(place, (value, i) => (start[i % 3] + (value / 65535) * size[i % 3]) / 1000),
        move = Float32Array.from(push, (value) => ((value / 32767) * reachMm) / 1000),
        deflection = new Float32Array(points);

    for (let i = 0; i < points; i++) deflection[i] = 1000 * Math.hypot(move[i * 3], move[i * 3 + 1], move[i * 3 + 2]);

    const corners = bytes(field.triangles);

    return {
        points,
        position,
        triangles: points > 65535 ? new Uint32Array(corners) : new Uint16Array(corners),
        stress: Float32Array.from(share, (value) => (value / 65535) * peakMPa),
        move,
        deflection,
        faces: new Uint16Array(bytes(field.faces)),
        names,
        reachMm,
    };
}

/** What the numbers in the packed strings are shares of. Without it twice the load would look like the same answer. */
const scaleOf = ({ peakMPa, reachMm, low, span }: StressField) => [peakMPa, reachMm, low.x, low.y, low.z, span.x, span.y, span.z].join();

/** Whether two answers look the same, so that a new verdict on an old calculation does not draw the part anew. */
export const samePicture = (a: StressField, b: StressField) => a.stress === b.stress && a.move === b.move && a.position === b.position && scaleOf(a) === scaleOf(b);

/** Whether a part still has the size and place in its own frame that it was tested with. The box of the part is in metres. */
export const fitsBox = ({ low, span }: Pick<StressField, 'low' | 'span'>, { min, max }: { min: Vector3; max: Vector3 }) =>
    (['x', 'y', 'z'] as const).every((axis) => {

        const slack = 0.01 + span[axis] * 1e-4;

        return Math.abs(low[axis] - min[axis] * 1000) < slack && Math.abs(low[axis] + span[axis] - max[axis] * 1000) < slack;
    });

const steps = [1, 2, 5];

/** How much to exaggerate the bending so that it shows: a round number that moves the part by a visible share of its size. */
export function pickExaggeration(reachMm: number, { x, y, z }: Vector3) {

    const wanted = (0.07 * Math.hypot(x, y, z)) / reachMm;

    // What already bends that far is shown as it is.
    if (!Number.isFinite(wanted) || wanted <= 1.5) return 1;

    const power = 10 ** Math.floor(Math.log10(wanted));

    return power * steps.findLast((step) => step * power <= wanted)!;
}
