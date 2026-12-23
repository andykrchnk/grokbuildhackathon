import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ColliderZod, ExtentZod, MeshDataZod, TransformZod, Vector3Zod } from './geometry.ts';

export const ComponentZod = z.object({ id: IdentifierZod, name: z.string().min(1), material: z.string().min(1) });
export type Component = z.infer<typeof ComponentZod>;

export const AssemblyZod = z.object({ name: z.string().min(1), groups: z.array(z.object({ name: z.string().min(1), components: z.array(ComponentZod) })) });
export type Assembly = z.infer<typeof AssemblyZod>;

/** Surface finishes. A finish only changes how a part looks, never its mass, friction or motion. */
export const FinishZod = z.enum([
    'polished',
    'brushed',
    'machined',
    'satin',
    'matte',
    'gloss',
    'cast',
    'anodized',
    'painted',
    'textured',
    'knurled',
    'layered',
    'grain',
    'woven',
    'clear',
]);
export type Finish = z.infer<typeof FinishZod>;

export const ColorZod = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const MaterialZod = z.object({
    name: z.string().min(1),
    density: z.number().positive(),
    friction: z.number().nonnegative(),
    /** Bounciness from 0 (dead) to 1 (elastic); the physics default applies when absent. */
    restitution: z.number().min(0).max(1).optional(),
    /** Display colour as #rrggbb. */
    color: ColorZod.optional(),
    /** Surface finish. Viewers pick a typical one from the name when it is absent. */
    finish: FinishZod.optional(),
});
export type Material = z.infer<typeof MaterialZod>;

/** Common engineering materials with typical density (kg/m³), dry friction and restitution. */
export const materialPresets = [
    { id: 'steel', name: 'Steel', density: 7850, friction: 0.6, restitution: 0.3, color: '#8c939b' },
    { id: 'stainless', name: 'Stainless steel', density: 8000, friction: 0.5, restitution: 0.3, color: '#b9bfc5' },
    { id: 'aluminium', name: 'Aluminium', density: 2700, friction: 0.45, restitution: 0.3, color: '#cdd2d8' },
    { id: 'titanium', name: 'Titanium', density: 4500, friction: 0.4, restitution: 0.3, color: '#9c968f' },
    { id: 'brass', name: 'Brass', density: 8500, friction: 0.35, restitution: 0.3, color: '#c9a24b' },
    { id: 'abs', name: 'ABS plastic', density: 1050, friction: 0.5, restitution: 0.4, color: '#e6e1d6' },
    { id: 'pla', name: 'PLA plastic', density: 1240, friction: 0.5, restitution: 0.35, color: '#f1f1ec' },
    { id: 'nylon', name: 'Nylon', density: 1150, friction: 0.3, restitution: 0.4, color: '#e9e4d8' },
    { id: 'carbon', name: 'Carbon fibre', density: 1600, friction: 0.4, restitution: 0.2, color: '#2c2e33' },
    { id: 'oak', name: 'Oak wood', density: 700, friction: 0.5, restitution: 0.3, color: '#a87b4f' },
    { id: 'rubber', name: 'Rubber', density: 1100, friction: 1, restitution: 0.8, color: '#27282c' },
    { id: 'glass', name: 'Glass', density: 2500, friction: 0.4, restitution: 0.2, color: '#a8cdd6' },
    { id: 'concrete', name: 'Concrete', density: 2400, friction: 0.7, restitution: 0.1, color: '#9b9a95' },
] as const satisfies readonly (Material & { id: string })[];

export const MaterialPresetIdZod = z.enum(materialPresets.map((preset) => preset.id) as [MaterialPresetId, ...MaterialPresetId[]]);
export type MaterialPresetId = (typeof materialPresets)[number]['id'];

/** The preset's material without its ID. */
export function presetMaterial(id: MaterialPresetId): Material {

    const { id: _, ...material } = materialPresets.find((preset) => preset.id === id)!;

    return material;
}

/** One change to a part's material: another preset, another look, or both. Null brings back the material's own look. */
export const MaterialChangeZod = z.object({
    material: MaterialPresetIdZod.optional(),
    finish: FinishZod.nullable().optional(),
    color: ColorZod.nullable().optional(),
});
export type MaterialChange = z.infer<typeof MaterialChangeZod>;

/** The material after a change. A new preset starts with its own look; a new look keeps every physical value. */
export function changeMaterial(current: Material, change: MaterialChange): Material {

    const { finish, color, ...rest } = change.material ? presetMaterial(change.material) : current;

    const own = materialPresets.find((preset) => preset.name === rest.name)?.color;

    const next = {
        finish: change.finish === undefined ? finish : (change.finish ?? undefined),
        color: change.color === undefined ? color : (change.color ?? own),
    };

    return { ...rest, ...(next.color && { color: next.color }), ...(next.finish && { finish: next.finish }) };
}

export const PartZod = ComponentZod.extend({
    material: MaterialZod,
    transform: TransformZod,
    mesh: MeshDataZod,
    colliders: z.array(ColliderZod).min(1),
    /** The compiler's measurement. Absent in older designs and where only a mesh is known. */
    extent: ExtentZod.optional(),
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

export const AssemblyPartZod = PartZod.omit({ mesh: true, colliders: true, extent: true }).extend({ geometry: IdentifierZod }).strict();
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

/** Writes a linkage in full. Anything else, a malformed linkage included, comes back as it is. */
export function expandLinkage(value: unknown) {

    if (typeof value !== 'object' || !value || !('links' in value)) return value;

    const parsed = LinkageZod.safeParse(value);

    return parsed.success ? parsed.data : value;
}

export const DesignSourceZod = z.strictObject({
    design: z.string().refine((text) => text.trim().length > 0),
    assembly: z.preprocess(expandLinkage, AssemblyDefinitionZod),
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

/** A version that builds but is not saved yet: its source and the model it gave. */
export const DesignDraftZod = z.object({ source: DesignSourceZod, model: DesignPreviewZod });
export type DesignDraft = z.infer<typeof DesignDraftZod>;
