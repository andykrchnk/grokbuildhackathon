import type { Quaternion, Vector3 } from '@repo/types';

export function rotate({ x, y, z }: Vector3, q: Quaternion): Vector3 {

    const u = 2 * (q.y * z - q.z * y);

    const v = 2 * (q.z * x - q.x * z);

    const w = 2 * (q.x * y - q.y * x);

    return { x: x + q.w * u + q.y * w - q.z * v, y: y + q.w * v + q.z * u - q.x * w, z: z + q.w * w + q.x * v - q.y * u };
}

/** The rotation b followed by a. */
export function multiply(a: Quaternion, b: Quaternion): Quaternion {

    return {
        x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
        y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
        z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
        w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    };
}
