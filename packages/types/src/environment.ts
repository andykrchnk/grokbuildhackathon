import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ColliderZod, TransformZod, Vector3Zod } from './geometry.ts';

export const EnvironmentShapeZod = ColliderZod;
export type EnvironmentShape = z.infer<typeof EnvironmentShapeZod>;

const ColorZod = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const FrictionZod = z.number().min(0).max(2);

export const EnvironmentObjectZod = z.object({
    id: IdentifierZod,
    transform: TransformZod,
    shape: EnvironmentShapeZod,
    /** Surface friction coefficient; the physics default applies when absent. */
    friction: FrictionZod.optional(),
    /** Display colour as #rrggbb; physics ignores it. */
    color: ColorZod.optional(),
});
export type EnvironmentObject = z.infer<typeof EnvironmentObjectZod>;

export const EnvironmentZod = z.object({
    gravity: Vector3Zod,
    objects: z.array(EnvironmentObjectZod).refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate environment object ID'),
});
export type Environment = z.infer<typeof EnvironmentZod>;

// A bounded, declarative test environment. Deterministic harness code turns it
// into physics geometry (see buildEnvironment); nothing here is executable.
// Lengths in metres, angles in degrees, +Y up. Each feature starts at (x, z)
// on the ground and runs along its heading: 0° is +X, positive turns towards -Z.

/** Downward gravity per preset, m/s². */
export const gravityPresets = { earth: 9.81, moon: 1.62, mars: 3.71, 'zero-g': 0 } as const;

export const GravityPresetZod = z.enum(['earth', 'moon', 'mars', 'zero-g']);
export type GravityPreset = z.infer<typeof GravityPresetZod>;

const metres = (min: number, max: number) => z.number().min(min).max(max);

const acceleration = metres(-30, 30);

const placement = { x: metres(-100, 100).default(0), z: metres(-100, 100).default(0), headingDeg: z.number().min(-360).max(360).default(0) };

const surface = { friction: FrictionZod.optional(), color: ColorZod.optional() };

const ObstacleZod = z.discriminatedUnion('shape', [
    z.strictObject({
        type: z.literal('obstacle'),
        shape: z.literal('box'),
        size: z.strictObject({ x: metres(0.01, 10), y: metres(0.01, 10), z: metres(0.01, 10) }).default({ x: 0.3, y: 0.3, z: 0.3 }),
        /** Height of its underside above the ground. */
        elevation: metres(0, 20).default(0),
        ...placement,
        ...surface,
    }),
    z.strictObject({
        type: z.literal('obstacle'),
        shape: z.literal('sphere'),
        radius: metres(0.01, 5).default(0.15),
        elevation: metres(0, 20).default(0),
        ...placement,
        ...surface,
    }),
]);

export const EnvironmentFeatureZod = z.discriminatedUnion('type', [
    /** Flat floor centred on the origin with its top at y = 0. */
    z.strictObject({ type: z.literal('ground'), length: metres(1, 300).default(100), width: metres(1, 300).default(40), ...surface }),
    /** Solid slope rising along the heading, then an optional flat landing at the top. Length is measured along the slope. */
    z.strictObject({
        type: z.literal('ramp'),
        angleDeg: z.number().min(1).max(60).default(15),
        length: metres(0.1, 50).default(3),
        width: metres(0.1, 20).default(2),
        landing: metres(0, 20).default(1),
        ...placement,
        ...surface,
    }),
    /** Solid steps climbing along the heading, then an optional flat landing. */
    z.strictObject({
        type: z.literal('stairs'),
        steps: z.int().min(1).max(30).default(5),
        rise: metres(0.01, 0.5).default(0.15),
        run: metres(0.05, 2).default(0.3),
        width: metres(0.1, 20).default(1.5),
        landing: metres(0, 20).default(1),
        ...placement,
        ...surface,
    }),
    /** Rough terrain: rounded bumps across the path. Jitter varies height and spacing reproducibly from the seed. */
    z.strictObject({
        type: z.literal('bumps'),
        count: z.int().min(1).max(40).default(10),
        height: metres(0.005, 0.5).default(0.03),
        spacing: metres(0.05, 5).default(0.5),
        width: metres(0.1, 20).default(2),
        jitter: z.number().min(0).max(0.9).default(0),
        seed: z.int().min(0).max(2147483647).default(1),
        ...placement,
        ...surface,
    }),
    /** Wall standing across the heading, centred on (x, z); width is measured across the heading. */
    z.strictObject({
        type: z.literal('wall'),
        width: metres(0.1, 100).default(4),
        height: metres(0.05, 10).default(1),
        thickness: metres(0.01, 2).default(0.2),
        ...placement,
        ...surface,
    }),
    ObstacleZod,
]);
export type EnvironmentFeature = z.infer<typeof EnvironmentFeatureZod>;

/** Most colliders a feature can produce; the spec refuses environments over `maxEnvironmentObjects`. */
export function featureObjectCount(feature: EnvironmentFeature) {

    if (feature.type === 'stairs') return feature.steps + (feature.landing > 0 ? 1 : 0);

    // A ramp is a plank, the solid support below it and the landing.
    if (feature.type === 'ramp') return 2 + (feature.landing > 0 ? 1 : 0);

    if (feature.type === 'bumps') return feature.count;

    return 1;
}

export const maxEnvironmentObjects = 160;

export const EnvironmentSpecZod = z
    .strictObject({
        gravity: z.union([GravityPresetZod, z.strictObject({ x: acceleration, y: acceleration, z: acceleration })]).default('earth'),
        /** Friction of every feature without its own. */
        groundFriction: FrictionZod.default(0.6),
        features: z
            .array(EnvironmentFeatureZod)
            .max(12)
            .prefault([{ type: 'ground' }]),
    })
    .refine((spec) => spec.features.reduce((total, feature) => total + featureObjectCount(feature), 0) <= maxEnvironmentObjects, 'Too many environment objects');
export type EnvironmentSpec = z.infer<typeof EnvironmentSpecZod>;
export type EnvironmentSpecInput = z.input<typeof EnvironmentSpecZod>;
