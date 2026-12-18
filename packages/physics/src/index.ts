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

    const vertices = new Float32Array(points.flatMap(({ x, y, z }) => [x, y, z]));

    if (collider.type === 'mesh' && !dynamic) return R.ColliderDesc.trimesh(vertices, new Uint32Array(collider.mesh.triangles.flat()));

    const hull = R.ColliderDesc.convexHull(vertices);

    if (!hull) throw new Error('A moving collider needs a solid convex hull');

    return hull;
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

    const body = engine.createRigidBody(desc.setTranslation(x, y, z).setRotation(rotation));

    for (const collider of part.colliders) engine.createCollider(shape(collider, dynamic).setDensity(part.material.density).setFriction(part.material.friction), body);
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

    if (joint.type === 'revolute' && joint.motor) throw new NotImplementedError('Torque-limited motor');

    if (joint.type !== 'fixed' && [a, b].some((frame) => Math.abs(frame.rotation.w) < 0.999999)) throw new NotImplementedError('Rotated moving joint frames');

    const data =
        joint.type === 'fixed'
            ? R.JointData.fixed(a.position, a.rotation, b.position, b.rotation)
            : joint.type === 'revolute'
              ? R.JointData.revolute(a.position, b.position, joint.axis)
              : R.JointData.prismatic(a.position, b.position, joint.axis);

    const link = active(world).engine.createImpulseJoint(data, lookup(world, joint.partA), lookup(world, joint.partB), true);

    link.setContactsEnabled(false);
}

function createWorld(config: WorldConfig): PhysicsWorld {

    const { environment, design } = config;

    const engine = new R.World(environment.gravity);

    const world: PhysicsWorld = { config, [internal]: { engine, bodies: new Map<string, R.RigidBody>(), step: 0 } };

    try {

        engine.timestep = config.config.timeStep;
        engine.numSolverIterations = 12;

        for (const object of environment.objects) {

            const {
                position: { x, y, z },
                rotation,
            } = object.transform;

            engine.createCollider(shape(object.shape, false).setTranslation(x, y, z).setRotation(rotation));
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

    return { step: state.step, transforms: Object.fromEntries(Array.from(state.bodies.keys(), (id) => [id, getTransform(world, id)])), measurements: [] };
}

function step(world: PhysicsWorld) {

    const state = active(world);

    state.engine.step();
    state.step++;

    return frame(world);
}

function simulate(world: PhysicsWorld): SimulationResult {

    const { config } = world.config;

    const frames = [frame(world)];

    for (let i = 0; i < config.steps; i++) frames.push(step(world));

    return { config, frames };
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

    throw new NotImplementedError('Torque-limited motor');
}

export const $$world = { initialize, create: createWorld, step, simulate, reset, dispose } as const;
export const $$body = { create: createBody, getTransform, getVelocity } as const;
export const $$joint = { create: createJoint, configureMotor } as const;
