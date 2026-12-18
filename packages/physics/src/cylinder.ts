import R from '@dimforge/rapier3d-compat';

import type { Vector3 } from '@repo/types';

// Recognize centered CAD cylinders only when both rims cover a full circle.
// A hole, hub, chamfer, sparse polygon or partial arc must keep the original hull.
export function cylinder(points: Vector3[]) {

    if (points.length < 64) return;

    for (const [axis, u, v] of [
        ['z', 'x', 'y'],
        ['y', 'z', 'x'],
        ['x', 'y', 'z'],
    ] as const) {

        const halfHeight = Math.abs(points[0][axis]);

        const radius = Math.hypot(points[0][u], points[0][v]);

        if (!radius || !halfHeight) continue;

        const rims = [new Set<number>(), new Set<number>()];

        const matches = points.every((point) => {

            if (Math.abs(Math.abs(point[axis]) - halfHeight) > halfHeight * 1e-5 || Math.abs(Math.hypot(point[u], point[v]) - radius) > radius * 1e-5) return false;

            const angle = Math.atan2(point[v], point[u]);

            rims[point[axis] > 0 ? 1 : 0].add(Math.floor(((angle + Math.PI) * 32) / (2 * Math.PI)) % 32);

            return true;
        });

        if (!matches || rims.some((rim) => rim.size !== 32)) continue;

        const shape = R.ColliderDesc.cylinder(halfHeight, radius);

        if (axis === 'y') return shape;

        return shape.setRotation({ x: axis === 'z' ? Math.SQRT1_2 : 0, y: 0, z: axis === 'x' ? -Math.SQRT1_2 : 0, w: Math.SQRT1_2 });
    }
}
