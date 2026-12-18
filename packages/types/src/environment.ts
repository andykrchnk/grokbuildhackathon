import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ColliderZod, TransformZod, Vector3Zod } from './geometry.ts';

export const EnvironmentShapeZod = ColliderZod;
export type EnvironmentShape = z.infer<typeof EnvironmentShapeZod>;

export const EnvironmentObjectZod = z.object({ id: IdentifierZod, transform: TransformZod, shape: EnvironmentShapeZod });
export type EnvironmentObject = z.infer<typeof EnvironmentObjectZod>;

export const EnvironmentZod = z.object({
    gravity: Vector3Zod,
    objects: z.array(EnvironmentObjectZod).refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate environment object ID'),
});
export type Environment = z.infer<typeof EnvironmentZod>;
