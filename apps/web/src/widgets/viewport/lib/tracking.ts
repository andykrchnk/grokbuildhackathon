import { followedPart, useSimulation } from '@/entities/simulation';

import type { Vector3 } from 'three';

/** How far the design has driven from its start, in the fitted view's units; how far it has climbed only on a course. */
export function trackedOffset(scale: number | undefined, out: Vector3, climbs = false) {

    out.set(0, 0, 0);

    const { live, result, time } = useSimulation.getState();

    // The agent's own simulation arrives pose by pose and has no recording yet.
    if (live) {

        const from = live.followed && live.start[live.followed]?.position;

        const to = live.followed && live.transforms[live.followed]?.position;

        return scale && from && to ? out.set((to.x - from.x) * scale, climbs ? (to.y - from.y) * scale : 0, (to.z - from.z) * scale) : out;
    }

    const part = result && scale ? followedPart(result) : undefined;

    if (!result || !scale || !part) return out;

    const origin = result.frames[0]?.transforms[part]?.position;

    const index = time / result.config.timeStep;

    const position = result.frames[Math.floor(index)]?.transforms[part]?.position;

    if (!origin || !position) return out;

    const next = result.frames[Math.ceil(index)]?.transforms[part]?.position ?? position;

    const fraction = index - Math.floor(index);

    const way = (axis: 'x' | 'y' | 'z') => (position[axis] + fraction * (next[axis] - position[axis]) - origin[axis]) * scale;

    return out.set(way('x'), climbs ? way('y') : 0, way('z'));
}
