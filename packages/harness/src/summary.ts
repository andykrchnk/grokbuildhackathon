import type { CompiledDesign, DesignPreview, Part, Vector3 } from '@repo/types';

// What a built design is, in numbers a person or a model can reason about.

export interface PartSummary {
    id: string;
    name: string;
    motion: Part['motion'];
    material: string;
    /** Extent along the part's own axes. */
    sizeMm: number[];
    /** The transform that places the part. */
    positionMm: number[];
    /** Corners of the box around the placed part. */
    boundsMm: { min: number[]; max: number[] };
    massG: number;
}
export interface DesignSummary {
    name: string;
    sizeMm: number[];
    massG: number;
    parts: PartSummary[];
    joints: { id: string; type: string; parts: [string, string]; axis?: Vector3; atMm: number[]; motor?: { targetVelocity: number; maxTorque: number } }[];
}

const significant = (value: number) => Number(value.toPrecision(4)) + 0;

function turn(v: Vector3, q: Part['transform']['rotation']): Vector3 {

    const x = 2 * (q.y * v.z - q.z * v.y),
        y = 2 * (q.z * v.x - q.x * v.z),
        z = 2 * (q.x * v.y - q.y * v.x);

    return { x: v.x + q.w * x + (q.y * z - q.z * y), y: v.y + q.w * y + (q.z * x - q.x * z), z: v.z + q.w * z + (q.x * y - q.y * x) };
}

function box() {

    const min = [Infinity, Infinity, Infinity];

    const max = [-Infinity, -Infinity, -Infinity];

    function add(point: number[]) {

        for (let axis = 0; axis < 3; axis++) {

            min[axis] = Math.min(min[axis], point[axis]);
            max[axis] = Math.max(max[axis], point[axis]);
        }
    }

    return { min, max, add, size: () => max.map((value, axis) => value - min[axis]) };
}

// Turning a part leaves rounding noise far below a micrometre.
const mm = (values: number[]) => values.map((value) => significant(Math.round(value * 1e6) / 1000));

/** Signed volume of a closed mesh in m³. */
function volume({ vertices, triangles }: Part['mesh']) {

    let total = 0;

    for (const [i, j, k] of triangles) {

        const a = vertices[i],
            b = vertices[j],
            c = vertices[k];

        total += a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x);
    }

    return Math.abs(total / 6);
}

/** Lists every part's size, place, material and mass, and every joint. */
export function summarizeDesign(design: CompiledDesign | DesignPreview): DesignSummary {

    const whole = box();

    let mass = 0;

    const parts = design.parts.map((part): PartSummary => {

        const local = box();

        const placed = box();

        const { position, rotation } = part.transform;

        for (const vertex of part.mesh.vertices) {

            local.add([vertex.x, vertex.y, vertex.z]);

            const turned = turn(vertex, rotation);

            placed.add([turned.x + position.x, turned.y + position.y, turned.z + position.z]);
        }

        whole.add(placed.min);
        whole.add(placed.max);

        const grams = volume(part.mesh) * part.material.density * 1000;

        mass += grams;

        return {
            id: part.id,
            name: part.name,
            motion: part.motion,
            material: part.material.name,
            sizeMm: mm(local.size()),
            positionMm: mm([position.x, position.y, position.z]),
            boundsMm: { min: mm(placed.min), max: mm(placed.max) },
            massG: significant(grams),
        };
    });

    const byId = new Map(design.parts.map((part) => [part.id, part]));

    const joints = (design.joints ?? []).map((joint) => {

        const part = byId.get(joint.partA);

        const local = part ? turn(joint.frameA.position, part.transform.rotation) : joint.frameA.position;

        const at = part ? [local.x + part.transform.position.x, local.y + part.transform.position.y, local.z + part.transform.position.z] : [local.x, local.y, local.z];

        return {
            id: joint.id,
            type: joint.type,
            parts: [joint.partA, joint.partB] as [string, string],
            atMm: mm(at),
            ...('axis' in joint ? { axis: joint.axis } : {}),
            ...('motor' in joint && joint.motor ? { motor: joint.motor } : {}),
        };
    });

    return { name: design.assembly.name, sizeMm: mm(whole.size()), massG: significant(mass), parts, joints };
}
