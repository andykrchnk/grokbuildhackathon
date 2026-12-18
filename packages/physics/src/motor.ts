import type { Motor, Vector3 } from '@repo/types';

import type { RigidBody } from '@dimforge/rapier3d-compat';

export interface Drive {
    a: RigidBody;
    b: RigidBody;
    axis: Vector3;
    motor: Motor;
    loadImpulse: number;
}

function rotate({ x, y, z }: Vector3, body: RigidBody) {

    const q = body.rotation();

    const u = 2 * (q.y * z - q.z * y);

    const v = 2 * (q.z * x - q.x * z);

    const w = 2 * (q.x * y - q.y * x);

    return { x: x + q.w * u + q.y * w - q.z * v, y: y + q.w * v + q.z * u - q.x * w, z: z + q.w * w + q.x * v - q.y * u };
}

// Project inverse inertia onto the hinge axis in world coordinates.
function inverseInertia(body: RigidBody, { x, y, z }: Vector3) {

    const m = body.effectiveWorldInvInertiaSqrt();

    return (m.m11 * x + m.m12 * y + m.m13 * z) ** 2 + (m.m21 * x + m.m22 * y + m.m23 * z) ** 2 + (m.m31 * x + m.m32 * y + m.m33 * z) ** 2;
}

export function drive(state: Drive, dt: number) {

    const { a, b, axis, motor } = state;

    const n = rotate(axis, a);

    const va = a.angvel(),
        vb = b.angvel();

    const speed = (vb.x - va.x) * n.x + (vb.y - va.y) * n.y + (vb.z - va.z) * n.z;

    const inverse = inverseInertia(a, n) + inverseInertia(b, n);

    const limit = motor.maxTorque * dt;

    const delta = inverse > 0 ? (motor.targetVelocity - speed) / inverse : 0;

    const clamp = (value: number) => Math.max(-limit, Math.min(limit, value));

    const impulse = clamp(delta + state.loadImpulse);

    // A ground-mounted motor also lifts its linkage. Integrate the persistent
    // speed error over 50 ms, bounded by the same torque limit as the drive.
    if (a.isFixed() || b.isFixed()) state.loadImpulse = clamp(state.loadImpulse + (dt / 0.05) * delta);

    const x = n.x * impulse,
        y = n.y * impulse,
        z = n.z * impulse;

    a.applyTorqueImpulse({ x: -x, y: -y, z: -z }, true);
    b.applyTorqueImpulse({ x, y, z }, true);

    return { torque: Math.abs(impulse) / dt, work: Math.max(0, impulse * (speed + 0.5 * impulse * inverse)) };
}
