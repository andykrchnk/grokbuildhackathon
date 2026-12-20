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

const AxisZod = Vector3Zod.refine(({ x, y, z }) => Math.abs(Math.hypot(x, y, z) - 1) < 1e-5, 'Expected a unit joint axis');

export const JointZod = z.discriminatedUnion('type', [
    z.strictObject({ ...connection, type: z.literal('fixed') }),
    z.strictObject({ ...connection, type: z.literal('revolute'), axis: AxisZod, motor: MotorZod.optional() }),
    z.strictObject({ ...connection, type: z.literal('prismatic'), axis: AxisZod }),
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

export const AssemblyPartZod = PartZod.omit({ mesh: true, colliders: true })
    .extend({ geometry: IdentifierZod, collision: z.literal('layered').optional() })
    .strict();
export type AssemblyPart = z.infer<typeof AssemblyPartZod>;

export const AssemblyDefinitionZod = z
    .strictObject({
        version: z.literal(1),
        name: z.string().trim().min(1),
        parts: z.array(AssemblyPartZod).min(1),
        joints: z.array(JointZod),
    })
    .superRefine(({ parts, joints }, ctx) => {

        const ids = new Set(parts.map((part) => part.id));

        if (ids.size !== parts.length) ctx.addIssue({ code: 'custom', path: ['parts'], message: 'Duplicate part ID' });

        if (new Set(joints.map((joint) => joint.id)).size !== joints.length) ctx.addIssue({ code: 'custom', path: ['joints'], message: 'Duplicate joint ID' });
        joints.forEach(({ partA, partB }, index) => {

            if (partA === partB || !ids.has(partA) || !ids.has(partB)) ctx.addIssue({ code: 'custom', path: ['joints', index], message: 'Expected two distinct existing parts' });
        });
    });
export type AssemblyDefinition = z.infer<typeof AssemblyDefinitionZod>;

// A linkage drawn in assembled millimetres needs only one anchor per hinge.
// Expand at input so physics, exports and snapshots keep the canonical SI schema.
const HingeFields = [IdentifierZod, IdentifierZod, IdentifierZod, z.tuple([z.number(), z.number(), z.number()]), z.enum(['x', 'y', 'z'])] as const;

const HingeZod = z.union([z.tuple(HingeFields), z.tuple([...HingeFields, z.tuple([z.number(), z.number().positive()])])]);

const LinkageZod = z
    .strictObject({
        version: z.literal(1),
        name: z.string(),
        links: z.array(z.tuple([IdentifierZod, z.string(), PartZod.shape.motion, MaterialZod])),
        hinges: z.array(HingeZod),
    })
    .transform(({ version, name, links, hinges }) => {

        const frame = (x = 0, y = 0, z = 0) => ({ position: { x: x / 1000, y: y / 1000, z: z / 1000 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });

        return {
            version,
            name,
            parts: links.map(([id, label, motion, material]) => ({ id, name: label, motion, material, geometry: id, transform: frame() })),
            joints: hinges.map(([id, partA, partB, point, axis, drive]) => ({
                id,
                type: 'revolute',
                partA,
                partB,
                frameA: frame(...point),
                frameB: frame(...point),
                axis: { x: Number(axis === 'x'), y: Number(axis === 'y'), z: Number(axis === 'z') },
                ...(drive ? { motor: { targetVelocity: drive[0], maxTorque: drive[1] } } : {}),
            })),
        };
    });

export const DesignSourceZod = z.strictObject({
    design: z.string().refine((text) => text.trim().length > 0),
    assembly: z.preprocess((value) => {

        if (typeof value !== 'object' || !value || !('links' in value)) return value;

        const parsed = LinkageZod.safeParse(value);

        return parsed.success ? parsed.data : value;
    }, AssemblyDefinitionZod),
});
export type DesignSource = z.infer<typeof DesignSourceZod>;

export const DesignPreviewZod = z.object({
    samples: z.array(z.record(IdentifierZod, TransformZod)).length(8).optional(),
    revision: z.uuid().optional(),
    iterationId: IdentifierZod.optional(),
    joints: z.array(JointZod).optional(),
    assembly: AssemblyZod,
    parts: z.array(PartZod.omit({ colliders: true })).min(1),
});
export type DesignPreview = z.infer<typeof DesignPreviewZod>;
