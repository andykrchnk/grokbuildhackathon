import { currentPose, followedPart, liveWay, positionIn, useSimulation } from '@/entities/simulation';

import type { Vector3 } from 'three';

/** How far the design has driven from its start, in the fitted view's units; how far it has climbed only on a course. */
export function trackedOffset(scale: number | undefined, out: Vector3, climbs = false) {

    out.set(0, 0, 0);

    if (!scale) return out;

    const { live, result } = useSimulation.getState();

    // The agent's own simulation arrives pose by pose and has no recording yet.
    if (live) {

        const way = liveWay(live);

        return out.set(way.x, climbs ? way.y : 0, way.z).multiplyScalar(scale);
    }

    const part = result ? followedPart(result) : undefined;

    const pose = currentPose();

    const from = part && result?.frames[0]?.transforms[part]?.position;

    const to = part && pose && positionIn(pose, part);

    return from && to ? out.set(to.x - from.x, climbs ? to.y - from.y : 0, to.z - from.z).multiplyScalar(scale) : out;
}
