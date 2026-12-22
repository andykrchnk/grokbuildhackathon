import { z } from 'zod';

export const Vector3Zod = z.object({ x: z.number(), y: z.number(), z: z.number() });
export type Vector3 = z.infer<typeof Vector3Zod>;

export const QuaternionZod = Vector3Zod.extend({ w: z.number() }).refine(({ x, y, z, w }) => Math.abs(Math.hypot(x, y, z, w) - 1) < 1e-5, 'Expected a unit quaternion');
export type Quaternion = z.infer<typeof QuaternionZod>;

export const TransformZod = z.object({ position: Vector3Zod, rotation: QuaternionZod });
export type Transform = z.infer<typeof TransformZod>;

export const MeshDataZod = z
    .object({ vertices: z.array(Vector3Zod).min(3), triangles: z.array(z.tuple([z.int().nonnegative(), z.int().nonnegative(), z.int().nonnegative()])).min(1) })
    .refine(({ vertices, triangles }) => triangles.every((face) => face.every((index) => index < vertices.length)), 'Invalid vertex index');
export type MeshData = z.infer<typeof MeshDataZod>;

/** The middle of a mesh's bounding box, in the mesh's own frame. */
export function meshMiddle({ vertices }: MeshData): Vector3 {

    const middle = (axis: keyof Vector3) => {

        let low = Infinity;

        let high = -Infinity;

        for (const vertex of vertices) {

            low = Math.min(low, vertex[axis]);
            high = Math.max(high, vertex[axis]);
        }

        return (low + high) / 2;
    };

    return { x: middle('x'), y: middle('y'), z: middle('z') };
}

/** Where a point of a part's own frame is once the part is placed. */
export function placePoint({ position: p, rotation: q }: Transform, { x, y, z }: Vector3): Vector3 {

    const u = 2 * (q.y * z - q.z * y),
        v = 2 * (q.z * x - q.x * z),
        w = 2 * (q.x * y - q.y * x);

    return { x: p.x + x + q.w * u + q.y * w - q.z * v, y: p.y + y + q.w * v + q.z * u - q.x * w, z: p.z + z + q.w * w + q.x * v - q.y * u };
}

export const ColliderZod = z.discriminatedUnion('type', [
    z.object({ type: z.literal('box'), size: Vector3Zod.refine(({ x, y, z }) => Math.min(x, y, z) > 0) }),
    z.object({ type: z.literal('sphere'), radius: z.number().positive() }),
    z.object({ type: z.literal('convexHull'), points: z.array(Vector3Zod).min(4) }),
    z.object({ type: z.literal('mesh'), mesh: MeshDataZod }),
]);
export type Collider = z.infer<typeof ColliderZod>;
