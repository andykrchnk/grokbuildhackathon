import R from '@dimforge/rapier3d-compat';

import {
    NotImplementedError,
    type Collider,
    type Environment,
    type CompiledDesign,
    type SimulationFrame,
    type SimulationConfig,
    type SimulationResult,
    type Vector3,
    type Transform,
    type Part,
    type Joint,
    type Motor,
} from '@repo/types';

import { cylinder } from './cylinder.ts';
import { drive, type Drive } from './motor.ts';

export interface PhysicsRuntime {
    version: string;
}

export interface WorldConfig {
    runtime: PhysicsRuntime;
    environment: Environment;
    design: CompiledDesign;
    config: SimulationConfig;
}

const internal = Symbol('Rapier world');

interface State {
    engine: R.World;
    bodies: Map<string, R.RigidBody>;
    step: number;
    substeps: number;
    drives: Map<string, Drive>;
    servos: Map<string, (dt: number) => void>;
    torque: number;
    work: number;
    contacts: number;
    environmentIds: Map<number, string>;
    environmentContacts: Set<string>;
    contactPairs: Map<string, [string, string]>;
    forces: Map<string, Vector3>;
    speed: number;
    acceleration: number;
}

export interface PhysicsWorld {
    readonly config: WorldConfig;
    [internal]: State | null;
}

async function initialize(): Promise<PhysicsRuntime> {

    await R.init();

    return { version: R.version() };
}

function active(world: PhysicsWorld) {

    if (!world[internal]) throw new Error('Physics world disposed');

    return world[internal];
}

function shape(collider: Collider, dynamic: boolean) {

    if (collider.type === 'box') {

        const { x, y, z } = collider.size;

        return R.ColliderDesc.cuboid(x / 2, y / 2, z / 2);
    }

    if (collider.type === 'sphere') return R.ColliderDesc.ball(collider.radius);

    const points = collider.type === 'mesh' ? collider.mesh.vertices : collider.points;

    // Detect axis-aligned boxes exactly, including displaced workpieces.
    if (dynamic && collider.type === 'convexHull' && points.length <= 48) {

        const bounds = (axis: 'x' | 'y' | 'z') => {

            const values = points.map((p) => p[axis]);

            return [Math.min(...values), Math.max(...values)];
        };

        const [x0, x1] = bounds('x'),
            [y0, y1] = bounds('y'),
            [z0, z1] = bounds('z');

        const corners = new Set<string>();

        for (const { x, y, z } of points) if ((x === x0 || x === x1) && (y === y0 || y === y1) && (z === z0 || z === z1)) corners.add([x, y, z].join(','));

        if (corners.size === 8) return R.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation((x1 + x0) / 2, (y1 + y0) / 2, (z1 + z0) / 2);
    }

    if (dynamic && collider.type === 'mesh') {

        const round = cylinder(points);

        if (round) return round;
    }

    const center = { x: 0, y: 0, z: 0 };

    if (dynamic && collider.type === 'convexHull')
        for (const point of points) {

            center.x += point.x / points.length;
            center.y += point.y / points.length;
            center.z += point.z / points.length;
        }

    const vertices = new Float32Array(points.flatMap(({ x, y, z }) => [x - center.x, y - center.y, z - center.z]));

    if (collider.type === 'mesh' && !dynamic) return R.ColliderDesc.trimesh(vertices, new Uint32Array(collider.mesh.triangles.flat()));

    const hull = R.ColliderDesc.convexHull(vertices);

    if (!hull) throw new Error('A moving collider needs a solid convex hull');

    return hull.setTranslation(center.x, center.y, center.z);
}

// Rapier 0.12 loses precision when computing mass properties of millimetre
// convex pieces in metres. Integrate the same hulls at 1000x, then restore SI
// units (mass scales with length cubed, inertia with length to the fifth).
function compoundMass(desc: R.RigidBodyDesc, part: Part) {

    const scratch = new R.World({ x: 0, y: 0, z: 0 });

    try {

        const proxy = scratch.createRigidBody(R.RigidBodyDesc.dynamic());

        for (const c of part.colliders) {

            if (c.type !== 'convexHull') throw new Error('Expected convex compound pieces');
            scratch.createCollider(shape({ type: 'convexHull', points: c.points.map((p) => ({ x: p.x * 1000, y: p.y * 1000, z: p.z * 1000 })) }, true), proxy);
        }

        const center = proxy.localCom(),
            inertia = proxy.principalInertia();

        const kg = part.material.density / 1e9;

        const moment = kg / 1e6;

        if (![proxy.mass(), inertia.x, inertia.y, inertia.z].every((value) => Number.isFinite(value) && value > 0) || ![center.x, center.y, center.z].every(Number.isFinite))
            throw new Error('Invalid compound mass properties');
        desc.setAdditionalMassProperties(
            proxy.mass() * kg,
            { x: center.x / 1000, y: center.y / 1000, z: center.z / 1000 },
            { x: inertia.x * moment, y: inertia.y * moment, z: inertia.z * moment },
            proxy.principalInertiaLocalFrame(),
        );
    } finally {

        scratch.free();
    }
}

function createBody(world: PhysicsWorld, part: Part) {

    const { engine, bodies } = active(world);

    if (bodies.has(part.id)) throw new Error('Duplicate body ID');

    const dynamic = part.motion === 'dynamic';

    const desc = dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed();

    const {
        position: { x, y, z },
        rotation,
    } = part.transform;

    const compound = dynamic && part.colliders.every((c) => c.type === 'convexHull');

    if (compound) compoundMass(desc, part);

    const body = engine.createRigidBody(desc.setTranslation(x, y, z).setRotation(rotation));

    for (const collider of part.colliders)
        engine.createCollider(
            shape(collider, dynamic)
                .setDensity(compound ? 0 : part.material.density)
                .setFriction(part.material.friction),
            body,
        );
    body.userData = part.id;
    bodies.set(part.id, body);
}

function lookup(world: PhysicsWorld, id: string) {

    const body = active(world).bodies.get(id);

    if (!body) throw new Error('Unknown rigid body');

    return body;
}

function getTransform(world: PhysicsWorld, id: string): Transform {

    const body = lookup(world, id);

    return { position: { ...body.translation() }, rotation: { ...body.rotation() } };
}

function getVelocity(world: PhysicsWorld, id: string): { linear: Vector3; angular: Vector3 } {

    const body = lookup(world, id);

    return { linear: { ...body.linvel() }, angular: { ...body.angvel() } };
}

function createJoint(world: PhysicsWorld, joint: Joint) {

    const { frameA: a, frameB: b } = joint;

    if (joint.type !== 'fixed' && [a, b].some((frame) => Math.abs(frame.rotation.w) < 0.999999)) throw new NotImplementedError('Rotated moving joint frames');

    const data =
        joint.type === 'fixed'
            ? R.JointData.fixed(a.position, a.rotation, b.position, b.rotation)
            : joint.type === 'revolute'
              ? R.JointData.revolute(a.position, b.position, joint.axis)
              : R.JointData.prismatic(a.position, b.position, joint.axis);

    const link = active(world).engine.createImpulseJoint(data, lookup(world, joint.partA), lookup(world, joint.partB), true);

    link.setContactsEnabled(false);

    if (joint.type === 'revolute' && joint.motor) configureMotor(world, joint.id, joint.motor);
}

function createWorld(config: WorldConfig): PhysicsWorld {

    const { environment, design } = config;

    const engine = new R.World(environment.gravity);

    const world: PhysicsWorld = {
        config,
        [internal]: {
            engine,
            bodies: new Map<string, R.RigidBody>(),
            step: 0,
            substeps: 1,
            drives: new Map(),
            servos: new Map(),
            torque: 0,
            work: 0,
            contacts: 0,
            environmentIds: new Map(),
            environmentContacts: new Set(),
            contactPairs: new Map(),
            forces: new Map(),
            speed: 0,
            acceleration: 0,
        },
    };

    try {

        engine.timestep = config.config.timeStep;
        engine.numSolverIterations = 12;

        for (const object of environment.objects) {

            const {
                position: { x, y, z },
                rotation,
            } = object.transform;

            const collider = engine.createCollider(shape(object.shape, false).setTranslation(x, y, z).setRotation(rotation));

            active(world).environmentIds.set(collider.handle, object.id);
        }

        for (const part of design.parts) createBody(world, part);

        for (const joint of design.joints) createJoint(world, joint);

        return world;
    } catch (error) {

        engine.free();
        throw error;
    }
}

function frame(world: PhysicsWorld): SimulationFrame {

    const state = active(world);

    const transforms = Object.fromEntries(Array.from(state.bodies.keys(), (id) => [id, getTransform(world, id)]));

    const measurements = [
        { metric: 'motorTorque', value: state.torque, unit: 'N·m' },
        { metric: 'motorWork', value: state.work, unit: 'J' },
        { metric: 'contacts', value: state.contacts, unit: '1' },
    ];

    const tracked = world.config.config.trackPartId;

    if (tracked) {

        const body = lookup(world, tracked);

        const omega = body.angvel();

        measurements.push(
            { metric: 'speed', value: state.speed, unit: 'm/s' },
            { metric: 'acceleration', value: state.acceleration, unit: 'm/s²' },
            { metric: 'angularSpeed', value: Math.hypot(omega.x, omega.y, omega.z), unit: 'rad/s' },
        );
    }

    return { step: state.step, transforms, measurements, ...(state.environmentContacts.size ? { environmentContacts: Array.from(state.environmentContacts) } : {}) };
}

function step(world: PhysicsWorld) {

    const state = active(world);

    const { timeStep, trackPartId } = world.config.config;

    state.torque = 0;

    for (let i = 0; i < state.substeps; i++) {

        for (const motor of state.drives.values()) {

            const { work, torque } = drive(motor, timeStep / state.substeps);

            state.work += work;
            state.torque = Math.max(state.torque, torque);
        }

        for (const move of state.servos.values()) move(timeStep / state.substeps);
        state.engine.step();
    }

    if (trackPartId) {

        const v = lookup(world, trackPartId).linvel();

        const speed = Math.hypot(v.x, v.y, v.z);

        state.acceleration = (speed - state.speed) / timeStep;
        state.speed = speed;
    }

    state.contacts = 0;
    state.environmentContacts.clear();
    state.engine.forEachCollider((collider) =>
        state.engine.contactPairsWith(collider, (other) => {

            if (collider.handle < other.handle)
                state.engine.contactPair(collider, other, (manifold) => {

                    if (!manifold.numSolverContacts()) return;
                    state.contacts++;

                    const environmentId = state.environmentIds.get(collider.handle) ?? state.environmentIds.get(other.handle);

                    if (environmentId) state.environmentContacts.add(environmentId);

                    if (state.contactPairs.size >= 16) return;

                    const a = collider.parent()?.userData;

                    const b = other.parent()?.userData;

                    if (typeof a === 'string' && typeof b === 'string') state.contactPairs.set(a + ':' + b, [a, b]);
                });
        }),
    );
    state.step++;

    return frame(world);
}

function simulate(world: PhysicsWorld): SimulationResult {

    const { config } = world.config;

    active(world).contactPairs.clear();

    const frames = [frame(world)];

    for (let i = 0; i < config.steps; i++) frames.push(step(world));

    return { config, frames, contactPairs: Array.from(active(world).contactPairs.values()) };
}

// Yield to the transport between batches without changing the solver timestep.
async function stream(world: PhysicsWorld, onFrame: (frame: SimulationFrame) => Promise<void>): Promise<SimulationResult> {

    const { config } = world.config;

    active(world).contactPairs.clear();

    const frames = [frame(world)];

    const stride = Math.max(1, Math.ceil(1 / (30 * config.timeStep)));

    await onFrame(frames[0]);

    for (let i = 1; i <= config.steps; i++) {

        const current = step(world);

        frames.push(current);

        if (i % stride === 0 || i === config.steps) await onFrame(current);
    }

    return { config, frames, contactPairs: Array.from(active(world).contactPairs.values()) };
}

function dispose(world: PhysicsWorld) {

    world[internal]?.engine.free();
    world[internal] = null;
}

function reset(world: PhysicsWorld) {

    const previous = active(world);

    world[internal] = createWorld(world.config)[internal];
    previous.engine.free();
}

function configureMotor(world: PhysicsWorld, jointId: string, motor: Motor): void {

    const joint = world.config.design.joints.find((item) => item.id === jointId);

    if (joint?.type !== 'revolute') throw new Error('Motor requires a revolute joint');

    const state = active(world);

    // Refresh torque and contacts together. Repeated internal solver steps with
    // a single motor impulse leave the wheel coasting between corrections.
    const dt = world.config.config.timeStep;

    if (dt > 1 / 8) throw new RangeError('Motor simulation requires a timestep of 1/8 s or smaller');

    const a = lookup(world, joint.partA);

    const b = lookup(world, joint.partB);

    // Long arms on fixed drives amplify hinge error under changing loads.
    const frequency = a.isFixed() || b.isFixed() ? 1920 : 480;

    state.substeps = Math.max(state.substeps, Math.ceil(dt * frequency));
    state.engine.timestep = dt / state.substeps;
    state.engine.numSolverIterations = 1;
    state.engine.numInternalPgsIterations = 24;
    state.drives.set(jointId, { a, b, axis: joint.axis, motor, loadImpulse: 0 });
}

function servo(world: PhysicsWorld, jointId: string, target: number, gain: number, damping: number, limit: number) {

    const joint = world.config.design.joints.find((item) => item.id === jointId);

    if (joint?.type !== 'prismatic') throw new Error('Servo requires a prismatic joint');

    if (![target, gain, damping, limit].every(Number.isFinite) || gain <= 0 || damping < 0 || limit <= 0) throw new RangeError('Invalid servo settings');

    const a = lookup(world, joint.partA);

    const b = lookup(world, joint.partB);

    const state = active(world);

    const dt = world.config.config.timeStep;

    if (dt > 1 / 8) throw new RangeError('Servo simulation requires a timestep of 1/8 s or smaller');
    state.substeps = Math.max(state.substeps, Math.ceil(dt * 1920));
    state.engine.timestep = dt / state.substeps;
    state.engine.numSolverIterations = 1;
    state.engine.numInternalPgsIterations = 32;

    const initialA = world.config.design.parts.find((part) => part.id === joint.partA)?.transform;

    const initialB = world.config.design.parts.find((part) => part.id === joint.partB)?.transform;

    if (!initialA || !initialB) throw new Error('Missing servo body');

    function project(axis: Vector3, from: Vector3, to: Vector3) {

        return axis.x * (to.x - from.x) + axis.y * (to.y - from.y) + axis.z * (to.z - from.z);
    }

    function direction(q: Transform['rotation']) {

        const { x, y, z } = jointAxis;

        const u = 2 * (q.y * z - q.z * y),
            v = 2 * (q.z * x - q.x * z),
            w = 2 * (q.x * y - q.y * x);

        return { x: x + q.w * u + q.y * w - q.z * v, y: y + q.w * v + q.z * u - q.x * w, z: z + q.w * w + q.x * v - q.y * u };
    }

    const jointAxis = joint.axis;

    const origin = project(direction(initialA.rotation), initialA.position, initialB.position);

    state.servos.set(jointId, (stepTime) => {

        const axis = direction(a.rotation());

        const travel = project(axis, a.translation(), b.translation()) - origin;

        // Measure the carriage relative to the moving guide at the same point.
        const center = b.worldCom();

        const guide = a.worldCom();

        const offset = { x: center.x - guide.x, y: center.y - guide.y, z: center.z - guide.z };

        const omega = a.angvel();

        const velocity = a.linvel();

        const speed = project(
            axis,
            {
                x: velocity.x + omega.y * offset.z - omega.z * offset.y,
                y: velocity.y + omega.z * offset.x - omega.x * offset.z,
                z: velocity.z + omega.x * offset.y - omega.y * offset.x,
            },
            b.linvel(),
        );

        const force = gain * (target - travel) - damping * speed;

        const impulse = Math.min(limit, Math.max(-limit, force)) * stepTime;

        const x = axis.x * impulse,
            y = axis.y * impulse,
            z = axis.z * impulse;

        a.applyImpulseAtPoint({ x: -x, y: -y, z: -z }, center, true);
        b.applyImpulse({ x, y, z }, true);
    });
}

function releaseMotor(world: PhysicsWorld, jointId: string): void {

    const state = active(world);

    if (!state.drives.delete(jointId) && !state.servos.delete(jointId)) throw new Error('No motor is driving ' + jointId);
}

function applyForce(world: PhysicsWorld, partId: string, force: Vector3): void {

    const body = lookup(world, partId);

    active(world).forces.set(partId, { ...force });
    body.resetForces(true);
    body.addForce(force, true);
}

function clearForce(world: PhysicsWorld, partId: string): void {

    active(world).forces.delete(partId);
    lookup(world, partId).resetForces(true);
}

function applyTorque(world: PhysicsWorld, id: string, torque: Vector3) {

    const body = lookup(world, id);

    body.resetTorques(true);
    body.addTorque(torque, true);
}

function clearTorque(world: PhysicsWorld, id: string) {

    lookup(world, id).resetTorques(true);
}

function contactForce(world: PhysicsWorld, first: string, second: string) {

    const { engine } = active(world);

    const a = lookup(world, first);

    const b = lookup(world, second);

    if (a === b) throw new Error('Contact measurement requires distinct bodies');

    let impulse = 0;

    for (let i = 0; i < a.numColliders(); i++) {

        for (let j = 0; j < b.numColliders(); j++) {

            engine.contactPair(a.collider(i), b.collider(j), (manifold) => {

                for (let k = 0; k < manifold.numContacts(); k++) impulse += manifold.contactImpulse(k);
            });
        }
    }

    // Rapier 0.12 reports the last solver substep's normal impulse.
    return (impulse * engine.numSolverIterations) / engine.timestep;
}

export const $$world = { initialize, create: createWorld, step, simulate, stream, reset, dispose } as const;
export const $$body = { create: createBody, getTransform, getVelocity, contactForce, applyForce, clearForce, applyTorque, clearTorque } as const;
export const $$joint = { create: createJoint, configureMotor, servo, releaseMotor } as const;
