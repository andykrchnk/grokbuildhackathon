import { type Camera, Matrix4, Quaternion, Vector3 } from 'three';

import type { Vector3 as Point } from '@repo/types';
import type { PreparedPart } from '@/entities/assembly';
import { currentPose } from '@/entities/simulation';
import { findFaces, lookFrom, moveAt, nearestSpot, useStress, type Skin } from '@/entities/stress';

import { stage } from './stage';

/** Distance from the spot, in radii of the part: near enough to read it, far enough to know where it is. */
const NEAR = 2;

/** The surface as it is drawn, and where a place of the part is on it: a part that is drawn bent has moved. */
function surfaceOf({ id, geometry }: PreparedPart, at: Point): { spot: Point; skin: Skin } {

    const { current } = stage;

    if (current?.shape && useStress.getState().draft?.partId === id) {

        const { skin, shape, bend } = current;

        const spot = nearestSpot(skin, at);

        const { x, y, z } = spot ? moveAt(skin, spot, shape.move) : { x: 0, y: 0, z: 0 };

        return {
            spot: { x: at.x + x * bend, y: at.y + y * bend, z: at.z + z * bend },
            skin: { ...skin, position: Float32Array.from(shape.position, (value, i) => value + shape.move[i]! * bend) },
        };
    }

    const { array: position, count } = geometry.getAttribute('position');

    const triangles = geometry.getIndex()!.array;

    return { spot: at, skin: { position, triangles, faces: findFaces(count, triangles) } };
}

/**
 * Where to stand and what to look at for a spot on a part, given in mm in the part's own frame.
 * The eye stays outside the part and turns no more than it has to.
 */
export function viewSpot(part: PreparedPart, at: Point, { offset, scale }: { offset: Vector3; scale: number }, camera: Camera, least: number) {

    const { position, rotation } = currentPose()?.from[part.id] ?? part.transform;

    const place = new Matrix4()
        .compose(offset, new Quaternion(), new Vector3(scale, scale, scale))
        .multiply(new Matrix4().compose(new Vector3(position.x, position.y, position.z), new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w), new Vector3(1, 1, 1)));

    const { spot, skin } = surfaceOf(part, { x: at.x / 1000, y: at.y / 1000, z: at.z / 1000 });

    const look = new Vector3(spot.x, spot.y, spot.z).applyMatrix4(place);

    const radius = part.geometry.boundingSphere?.radius ?? 0.05;

    const now = camera.getWorldPosition(new Vector3()).applyMatrix4(place.clone().invert());

    const way = lookFrom(skin, spot, { x: now.x - spot.x, y: now.y - spot.y, z: now.z - spot.z }, radius);

    const eye = new Vector3(way.x, way.y, way.z)
        .transformDirection(place)
        .multiplyScalar(Math.max(least, radius * scale * NEAR))
        .add(look);

    return [eye.x, eye.y, eye.z, look.x, look.y, look.z] as const;
}
