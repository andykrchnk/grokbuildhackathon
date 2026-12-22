import { type Level, locate } from './system.ts';
import { cross } from './surface.ts';
import { solveSymmetric } from './element.ts';

import type { Point, Samples } from './surface.ts';

/** What pushes on a part of the skin, in newtons and newton millimetres. */
export interface Push {
    samples: Samples;
    force: Point;
    moment: Point;
    /** Megapascals straight into the skin. */
    pressure: number;
    /** Point that the force passes through. The middle of the loaded skin when absent. */
    through?: Point;
    /** A pin pushes only on the side of the hole that it moves towards. */
    isPin: boolean;
}

/** Force per unit of area at every sample, x y z in turn. */
export function traction({ samples, force, moment, pressure, through, isPin }: Push) {

    const { count, at, normal, area } = samples;

    const out = new Float64Array(count * 3);

    const total = area.reduce((sum, a) => sum + a, 0);

    if (!total) return out;

    const size = Math.hypot(...force);

    const weights = new Float64Array(count).fill(1);

    if (isPin && size) {

        for (let s = 0; s < count; s++) weights[s] = Math.max(0, -(normal[s * 3] * force[0] + normal[s * 3 + 1] * force[1] + normal[s * 3 + 2] * force[2]) / size);

        // Along its axis a pin drags on the whole hole.
        if (weights.reduce((sum, w, s) => sum + w * area[s], 0) < total * 0.05) weights.fill(1);
    }

    const weight = weights.reduce((sum, w, s) => sum + w * area[s], 0);

    const middle: Point = [0, 0, 0],
        push: Point = [0, 0, 0];

    for (let s = 0; s < count; s++) {

        for (let k = 0; k < 3; k++) {

            out[s * 3 + k] = (force[k] * weights[s]) / weight - pressure * normal[s * 3 + k];
            middle[k] += (at[s * 3 + k] * area[s]) / total;
        }
    }

    // The spread above has a moment of its own. What is missing to the wanted one is added as a
    // force that grows with the distance from the middle, as a stiff plate on the skin would press.
    const wanted: Point = [...moment];

    const arm = cross(through ? through.map((v, k) => v - middle[k]) : [0, 0, 0], force);

    for (let k = 0; k < 3; k++) wanted[k] += arm[k];

    const inertia = new Float64Array(9);

    for (let s = 0; s < count; s++) {

        const r: Point = [at[s * 3] - middle[0], at[s * 3 + 1] - middle[1], at[s * 3 + 2] - middle[2]];

        const spread: Point = [out[s * 3] + pressure * normal[s * 3], out[s * 3 + 1] + pressure * normal[s * 3 + 1], out[s * 3 + 2] + pressure * normal[s * 3 + 2]];

        const own = cross(r, spread);

        const square = r[0] ** 2 + r[1] ** 2 + r[2] ** 2;

        for (let k = 0; k < 3; k++) {

            push[k] += own[k] * area[s];

            for (let j = 0; j < 3; j++) inertia[k * 3 + j] += area[s] * ((k === j ? square : 0) - r[k] * r[j]);
        }
    }

    const missing = Float64Array.from(wanted, (value, k) => value - push[k]);

    const scale = Math.hypot(...force) * Math.sqrt(total) + Math.hypot(...moment);

    // A pin that is not asked to twist keeps its even push along the hole.
    if (Math.hypot(...missing) <= scale * 1e-6 || (isPin && !through && !Math.hypot(...moment))) return out;

    solveSymmetric(inertia, 3, missing, 1);

    for (let s = 0; s < count; s++) {

        const turn = cross(missing, [at[s * 3] - middle[0], at[s * 3 + 1] - middle[1], at[s * 3 + 2] - middle[2]]);

        for (let k = 0; k < 3; k++) out[s * 3 + k] += turn[k];
    }

    return out;
}

/** Turns a push on the skin into forces on the nodes. */
export function addPush(level: Level, load: Float64Array, push: Push) {

    const pull = traction(push);

    const { samples } = push;

    for (let s = 0; s < samples.count; s++) {

        const { cell, shape } = locate(level, samples.at, s * 3, samples.normal);

        if (cell < 0) continue;

        for (let n = 0; n < 8; n++) {

            const node = level.corners[cell * 8 + n] * 3;

            for (let k = 0; k < 3; k++) load[node + k] += shape[n] * pull[s * 3 + k] * samples.area[s];
        }
    }
}

/** Adds a force per volume, in N/mm³. */
export function addWeight(level: Level, load: Float64Array, density: Point) {

    level.grid.cells.forEach((_, c) => {

        const { share } = level.matrices[level.matrixOf[c]];

        for (let n = 0; n < 8; n++) {

            const node = level.corners[c * 8 + n] * 3;

            for (let k = 0; k < 3; k++) load[node + k] += share[n] * density[k];
        }
    });
}
