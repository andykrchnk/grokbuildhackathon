import { type Load, type MeshData, placePoint, type Quaternion, type Vector3 } from '@repo/types';

import { length } from './marks.ts';
import { describeFace, findFaces, nearestSpot } from './skin.ts';

const times = ({ x, y, z }: Vector3, by: number): Vector3 => ({ x: x * by, y: y * by, z: z * by });

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

const unit = (vector: Vector3): Vector3 | undefined => {

    const size = length(vector);

    return size ? times(vector, 1 / size) : undefined;
};

/** Digits worth showing in a field. What is left of a rotation is not a real sideways push. */
const tidy = (vector: Vector3): Vector3 => {

    const small = length(vector) * 1e-6;

    const [x, y, z] = [vector.x, vector.y, vector.z].map((value) => (Math.abs(value) < small ? 0 : Number(value.toPrecision(4))));

    return { x, y, z };
};

/** A vector of the same direction with another size. */
export const resize = (vector: Vector3, size: number) => tidy(times(unit(vector) ?? { x: 0, y: -1, z: 0 }, size));

/** A direction of the world as a turned part sees it. */
function toPart({ x, y, z, w }: Quaternion, direction: Vector3) {

    return placePoint({ position: { x: 0, y: 0, z: 0 }, rotation: { x: -x, y: -y, z: -z, w } }, direction);
}

/** What is known of the surface under a point in mm before any calculation: which way it looks, and the middle line of a hole or a shaft. */
export function surfaceAt({ vertices, triangles }: Pick<MeshData, 'vertices' | 'triangles'>, at: Vector3): { normal?: Vector3; axis?: Vector3 } {

    // The mesh is in metres.
    const flat = { position: vertices.flatMap(({ x, y, z }) => [x, y, z]), triangles: triangles.flat() };

    const skin = { ...flat, faces: findFaces(vertices.length, flat.triangles) };

    const spot = nearestSpot(skin, times(at, 1e-3));

    if (!spot) return {};

    const { normal = spot.normal, axis } = describeFace(skin, skin.faces[spot.triangle]);

    return { normal, ...(axis && { axis }) };
}

export const forceWays = ['push', 'pull', 'down', 'up', 'left', 'right', 'front', 'back'] as const;

export const twistWays = ['face', 'vertical', 'sideways', 'forward'] as const;

export type Way = (typeof forceWays)[number] | (typeof twistWays)[number];

export const wayNames: Record<Way | 'custom', string> = {
    push: 'Push into the face',
    pull: 'Pull off the face',
    down: 'Down',
    up: 'Up',
    left: 'Left',
    right: 'Right',
    front: 'Front',
    back: 'Back',
    face: 'Around the face',
    vertical: 'Around up and down',
    sideways: 'Around left and right',
    forward: 'Around front and back',
    custom: 'Custom',
};

/** Which way each preset points for a part that stands in the design with this rotation, in the part's own frame. */
export function waysOf(rotation: Quaternion, normal: Vector3 | undefined, axis?: Vector3): Partial<Record<Way, Vector3>> {

    const right = toPart(rotation, { x: 1, y: 0, z: 0 }),
        up = toPart(rotation, { x: 0, y: 1, z: 0 }),
        front = toPart(rotation, { x: 0, y: 0, z: 1 });

    return {
        ...(normal && { push: times(normal, -1), pull: normal }),
        down: times(up, -1),
        up,
        left: times(right, -1),
        right,
        front,
        back: times(front, -1),
        ...((axis ?? normal) && { face: axis ?? normal }),
        vertical: up,
        sideways: right,
        forward: front,
    };
}

const SAME = 0.9999;

/** The preset that a load points along. A twist keeps its name when it turns the other way round. */
export function wayOf(vector: Vector3, kind: 'force' | 'torque', ways: Partial<Record<Way, Vector3>>, chosen?: Way | 'custom'): Way | 'custom' {

    const heading = unit(vector);

    if (!heading || chosen === 'custom') return 'custom';

    const fits = (way: Way) => {

        const along = ways[way] ? dot(heading, ways[way]) : 0;

        return (kind === 'torque' ? Math.abs(along) : along) > SAME;
    };

    // On a top face, down and push are the same. What the person picked keeps its name.
    if (chosen && fits(chosen)) return chosen;

    const known: readonly Way[] = kind === 'torque' ? twistWays : [...forceWays.slice(2), ...forceWays.slice(0, 2)];

    return known.find(fits) ?? 'custom';
}

/** How large and which way a load is, whatever its kind. */
export const vectorOf = (load: Load) => (load.kind === 'torque' ? load.torque : load.kind === 'pressure' ? undefined : load.force);

/** The same load with another strength, in N, N·m or MPa. A name such as "Hand, 50 N" would then be wrong, so it goes. */
export function withSize({ label, ...load }: Load, size: number): Load {

    const named = { ...load, ...(label && !/\d/.test(label) && { label }) };

    if (named.kind === 'pressure') return { ...named, pressureMPa: Math.sign(named.pressureMPa) * size };

    return named.kind === 'torque' ? { ...named, torque: resize(named.torque, size) } : { ...named, force: resize(named.force, size) };
}

/** The same load along another direction. */
export function withWay(load: Load, way: Vector3): Load {

    if (load.kind === 'pressure') return load;

    return load.kind === 'torque' ? { ...load, torque: resize(way, length(load.torque)) } : { ...load, force: resize(way, length(load.force)) };
}

/** 0.1 MPa is the pressure of the air around us. */
const PRESSURE = 0.1;

const neat = (value: number) => Number(value.toPrecision(2));

/** Turns a load into another kind in the same place, with a strength that suits a part of this size. */
export function convertLoad(load: Load, kind: Load['kind'], { normal, axis, partMm }: { normal?: Vector3; axis?: Vector3; partMm: number }): Load {

    if (load.kind === kind) return load;

    const { id, label, on } = load;

    const place = { id, ...(label && { label }), on };

    const inward = normal ? times(normal, -1) : { x: 0, y: -1, z: 0 };

    // Half the part is about as long a lever as a person would think of.
    const arm = partMm / 2000;

    const force = load.kind === 'torque' ? neat(length(load.torque) / arm) : load.kind === 'pressure' ? 50 : length(load.force);

    const push = load.kind === 'force' || load.kind === 'spot' ? load.force : resize(inward, Math.max(force, 1e-3) * (load.kind === 'pressure' ? Math.sign(load.pressureMPa) : 1));

    switch (kind) {
        case 'force':
            return { ...place, kind, force: push };
        case 'spot':
            return { ...place, on: on.slice(0, 1), kind, force: push, radiusMm: Math.max(0.5, neat(partMm * 0.03)) };
        case 'pressure':
            return { ...place, kind, pressureMPa: normal && dot(push, normal) > 0 ? -PRESSURE : PRESSURE };
        case 'torque':
            return { ...place, kind, torque: resize(axis ?? normal ?? { x: 0, y: 1, z: 0 }, Math.max(1e-3, neat(force * arm))) };
    }
}
