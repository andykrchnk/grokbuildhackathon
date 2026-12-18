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

export const ColliderZod = z.discriminatedUnion('type', [
    z.object({ type: z.literal('box'), size: Vector3Zod.refine(({ x, y, z }) => Math.min(x, y, z) > 0) }),
    z.object({ type: z.literal('sphere'), radius: z.number().positive() }),
    z.object({ type: z.literal('convexHull'), points: z.array(Vector3Zod).min(4) }),
    z.object({ type: z.literal('mesh'), mesh: MeshDataZod }),
]);
export type Collider = z.infer<typeof ColliderZod>;
