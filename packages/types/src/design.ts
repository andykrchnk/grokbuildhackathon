import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ColliderZod, MeshDataZod, TransformZod, Vector3Zod } from './geometry.ts';

export const ComponentZod = z.object({ id: IdentifierZod, name: z.string().min(1), material: z.string().min(1) });
export type Component = z.infer<typeof ComponentZod>;

export const AssemblyZod = z.object({ name: z.string().min(1), groups: z.array(z.object({ name: z.string().min(1), components: z.array(ComponentZod) })) });
export type Assembly = z.infer<typeof AssemblyZod>;

export const MaterialZod = z.object({ name: z.string().min(1), density: z.number().positive(), friction: z.number().nonnegative() });
export type Material = z.infer<typeof MaterialZod>;

export const PartZod = ComponentZod.extend({
    material: MaterialZod,
    transform: TransformZod,
    mesh: MeshDataZod,
    colliders: z.array(ColliderZod).min(1),
    motion: z.enum(['fixed', 'dynamic']),
});
export type Part = z.infer<typeof PartZod>;

export const MotorZod = z.object({ targetVelocity: z.number(), maxTorque: z.number().positive() });
export type Motor = z.infer<typeof MotorZod>;

const connection = { id: IdentifierZod, partA: IdentifierZod, partB: IdentifierZod, frameA: TransformZod, frameB: TransformZod };

export const JointZod = z.discriminatedUnion('type', [
    z.object({ ...connection, type: z.literal('fixed') }),
    z.object({ ...connection, type: z.literal('revolute'), axis: Vector3Zod, motor: MotorZod.optional() }),
    z.object({ ...connection, type: z.literal('prismatic'), axis: Vector3Zod }),
]);
export type Joint = z.infer<typeof JointZod>;

export const CompiledDesignZod = z.object({ assembly: AssemblyZod, parts: z.array(PartZod).min(1), joints: z.array(JointZod) }).refine(({ parts, joints, assembly }) => {

    const ids = new Set(parts.map((p) => p.id));

    const components = assembly.groups.flatMap((group) => group.components);

    return (
        ids.size === parts.length &&
        new Set(joints.map((j) => j.id)).size === joints.length &&
        components.length === ids.size &&
        new Set(components.map((c) => c.id)).size === ids.size &&
        components.every((c) => ids.has(c.id)) &&
        joints.every((j) => j.partA !== j.partB && ids.has(j.partA) && ids.has(j.partB))
    );
}, 'Expected unique IDs, matching assembly members and valid joint endpoints');
export type CompiledDesign = z.infer<typeof CompiledDesignZod>;

export const DesignSourceZod = z.object({ design: z.string(), assembly: z.string() });
export type DesignSource = z.infer<typeof DesignSourceZod>;
