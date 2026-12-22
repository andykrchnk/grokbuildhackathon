import R from '@dimforge/rapier3d-compat';

import {
    DesignFormatError,
    NotImplementedError,
    meshMiddle,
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

import { separate, type Separation, type Solid } from './contacts.ts';
import { cylinder } from './cylinder.ts';
import { drive, type Drive } from './motor.ts';
import { multiply, rotate } from './rotation.ts';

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

/**
 * Rapier works on objects of about one unit. In metres the inertia of a small part falls below its
 * rounding limits: hinges drift and motors barely turn. The solver therefore counts in centimetres,
 * while mass stays in kilograms, so a torque is a hundred squared times larger.
 */
const UNIT = 100;

const TORQUE = UNIT ** 2;

// Longest solver step in seconds. Hinges on a fixed body need a finer one, because a long arm
// amplifies their error under a changing load.
const STEP = 1 / 480;

const FIXED_DRIVE_STEP = 1 / 1920;

// How deep in the ground a part may start before the result says so: 1 mm in solver units.
const BURIED = 0.1;

// Rapier's contact search fails now and then for two shapes with exactly the same centre, and
// designs stand at the origin like the ground does. The shift is 0.03 mm, in solver units.
const OFF_CENTRE = { x: 0.0031, z: 0.0017 };

/** Parts joined rigidly move as one body, which starts unrotated at its first part. */
interface Placement {
    body: R.RigidBody;
    /** The part in its body's frame, in solver units. */
    offset: Transform;
    /** Middle of the part in its body's frame, for parts that share a body. */
    middle?: Vector3;
}

interface State {
    engine: R.World;
    placements: Map<string, Placement>;
    solids: Solid[];
    separation?: Separation;
    /** Only a step with a queue asks the hooks which parts may touch. */
    queue: R.EventQueue;
    step: number;
    substeps: number;
    drives: Map<string, Drive>;
    torque: number;
    work: number;
    contacts: number;
    environmentIds: Map<number, string>;
    environmentContacts: Set<string>;
    contactPairs: Map<string, [string, string]>;
    /** Forces that keep pushing until they are cleared, in newtons. */
    forces: Map<string, Vector3>;
    velocity: Vector3;
    acceleration: number;
    buried: string[];
}

export interface PhysicsWorld {
    readonly config: WorldConfig;
    [internal]: State | null;
}

let starting: Promise<PhysicsRuntime> | undefined;

/**
 * Loads the engine once. Rapier keeps it in one global, and two loads at the same moment replace
 * it under worlds that already exist, which then share and corrupt each other's memory.
 */
function initialize(): Promise<PhysicsRuntime> {

    starting ??= R.init().then(
        () => ({ version: R.version() }),
        (error: unknown) => {

            starting = undefined;
            throw error;
        },
    );

    return starting;
}

function active(world: PhysicsWorld) {

    if (!world[internal]) throw new Error('Physics world disposed');

    return world[internal];
}

const scaled = ({ x, y, z }: Vector3, by = UNIT) => ({ x: x * by, y: y * by, z: z * by });

function surface({ vertices, triangles }: Part['mesh']) {

    const points = new Float32Array(vertices.flatMap(({ x, y, z }) => [x * UNIT, y * UNIT, z * UNIT]));

    return R.ColliderDesc.trimesh(points, new Uint32Array(triangles.flat()));
}

function shape(collider: Collider, dynamic: boolean) {

    if (collider.type === 'box') {

        const { x, y, z } = collider.size;

        return R.ColliderDesc.cuboid((x * UNIT) / 2, (y * UNIT) / 2, (z * UNIT) / 2);
    }

    if (collider.type === 'sphere') return R.ColliderDesc.ball(collider.radius * UNIT);

    if (collider.type === 'mesh' && !dynamic) return surface(collider.mesh);

    const points = (collider.type === 'mesh' ? collider.mesh.vertices : collider.points).map((point) => scaled(point));

    if (collider.type === 'mesh') {

        const round = cylinder(points);

        if (round) return round;
    }

    const hull = R.ColliderDesc.convexHull(new Float32Array(points.flatMap(({ x, y, z }) => [x, y, z])));

    if (!hull) throw new Error('A moving collider needs a solid convex hull');

    return hull;
}

/**
 * Mass, centre and inertia of a moving body from the real surface of its parts. Their convex hulls
 * would weigh a tray or a pulley as if it were solid.
 */
function weigh(shapes: { collider: Collider; desc: R.ColliderDesc; rotation: Transform['rotation'] }[]) {

    const engine = new R.World({ x: 0, y: 0, z: 0 });

    const mass = (desc: R.ColliderDesc) => engine.createCollider(desc).mass();

    try {

        const body = engine.createRigidBody(R.RigidBodyDesc.dynamic());

        for (const { collider, desc, rotation } of shapes) {

            const { x, y, z } = desc.translation;

            const real = collider.type === 'mesh' && surface(collider.mesh).setTranslation(x, y, z).setRotation(rotation).setDensity(desc.density);

            const measured = real ? mass(real) : 0;

            // A surface with gaps has no volume to trust.
            engine.createCollider(real && measured > 0 && measured <= mass(desc) * 1.01 ? real : desc, body);
        }

        body.recomputeMassPropertiesFromColliders();

        return { mass: body.mass(), centre: body.localCom(), inertia: body.principalInertia(), frame: body.principalInertiaLocalFrame() };
    } finally {

        engine.free();
    }
}

/** Creates one body for parts that are joined rigidly. A fixed part holds all of them in place. */
function createBody(world: PhysicsWorld, parts: Part[]) {

    const { engine, placements, solids } = active(world);

    const dynamic = parts.every((part) => part.motion === 'dynamic');

    const origin = scaled(parts[0].transform.position);

    const body = engine.createRigidBody((dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed()).setTranslation(origin.x, origin.y, origin.z));

    const shapes: Parameters<typeof weigh>[0] = [];

    for (const part of parts) {

        if (placements.has(part.id)) throw new Error('Duplicate body ID');

        const { density, friction, restitution } = part.material;

        const position = scaled(part.transform.position);

        const offset = { position: { x: position.x - origin.x, y: position.y - origin.y, z: position.z - origin.z }, rotation: part.transform.rotation };

        placements.set(part.id, { body, offset, middle: parts.length > 1 ? middleOf(part, offset) : undefined });

        for (const collider of part.colliders) {

            const desc = shape(collider, dynamic);

            // A cylinder comes with its own rotation inside the part.
            desc.setTranslation(offset.position.x, offset.position.y, offset.position.z)
                .setRotation(multiply(offset.rotation, desc.rotation))
                .setDensity(density / UNIT ** 3)
                .setFriction(friction);

            if (restitution !== undefined) desc.setRestitution(restitution);

            shapes.push({ collider, desc, rotation: offset.rotation });
            solids.push({ part, dynamic, collider: engine.createCollider(desc, body) });
        }
    }

    if (!dynamic) return;

    const { mass, centre, inertia, frame: axes } = weigh(shapes);

    for (let i = 0; i < body.numColliders(); i++) body.collider(i).setDensity(0);
    body.setAdditionalMassProperties(mass, centre, inertia, axes, true);
    body.recomputeMassPropertiesFromColliders();
}

function middleOf({ mesh }: Part, { position, rotation }: Transform) {

    const arm = rotate(scaled(meshMiddle(mesh)), rotation);

    return { x: position.x + arm.x, y: position.y + arm.y, z: position.z + arm.z };
}

/** Groups parts connected by fixed joints. */
function rigidGroups(parts: Part[], joints: Joint[]) {

    const groups = new Map(parts.map((part) => [part.id, [part]]));

    for (const joint of joints) {

        if (joint.type !== 'fixed') continue;

        const a = groups.get(joint.partA);

        const b = groups.get(joint.partB);

        if (!a || !b) throw new Error('Unknown rigid body');

        if (a === b) continue;
        a.push(...b);

        for (const part of b) groups.set(part.id, a);
    }

    return parts.map((part) => groups.get(part.id)!).filter((group, index) => group[0] === parts[index]);
}

function lookup(world: PhysicsWorld, id: string) {

    const placement = active(world).placements.get(id);

    if (!placement) throw new Error('Unknown rigid body');

    return placement;
}

function getTransform(world: PhysicsWorld, id: string): Transform {

    const { body, offset } = lookup(world, id);

    const rotation = body.rotation();

    const { x, y, z } = body.translation();

    const arm = rotate(offset.position, rotation);

    return { position: scaled({ x: x + arm.x, y: y + arm.y, z: z + arm.z }, 1 / UNIT), rotation: multiply(rotation, offset.rotation) };
}

/** Velocity of the centre of mass, or of the part's middle when it shares its body with other parts. */
function getVelocity(world: PhysicsWorld, id: string): { linear: Vector3; angular: Vector3 } {

    const { body, middle } = lookup(world, id);

    const v = body.linvel();

    const w = body.angvel();

    if (!middle) return { linear: scaled(v, 1 / UNIT), angular: { ...w } };

    const centre = body.localCom();

    const r = rotate({ x: middle.x - centre.x, y: middle.y - centre.y, z: middle.z - centre.z }, body.rotation());

    return {
        linear: scaled({ x: v.x + w.y * r.z - w.z * r.y, y: v.y + w.z * r.x - w.x * r.z, z: v.z + w.x * r.y - w.y * r.x }, 1 / UNIT),
        angular: { ...w },
    };
}

function createJoint(world: PhysicsWorld, joint: Joint) {

    const { frameA, frameB } = joint;

    // Rigidly joined parts are already one body.
    if (joint.type === 'fixed') return;

    if ([frameA, frameB].some((frame) => Math.abs(frame.rotation.w) < 0.999999)) throw new NotImplementedError('Rotated moving joint frames');

    const a = lookup(world, joint.partA);

    const b = lookup(world, joint.partB);

    if (a.body === b.body) throw new DesignFormatError(`Joint ${joint.id} cannot move: ${joint.partA} and ${joint.partB} are also held together by fixed joints.`);

    const anchor = ({ offset }: Placement, position: Vector3) => {

        const arm = rotate(scaled(position), offset.rotation);

        return { x: offset.position.x + arm.x, y: offset.position.y + arm.y, z: offset.position.z + arm.z };
    };

    // Bodies start unrotated, so one world direction is the axis in both.
    const axis = rotate(joint.axis, a.offset.rotation);

    const data = R.JointData[joint.type](anchor(a, frameA.position), anchor(b, frameB.position), axis);

    active(world).engine.createImpulseJoint(data, a.body, b.body, true);

    if (joint.type === 'revolute' && joint.motor) configureMotor(world, joint.id, joint.motor);
}

function createWorld(config: WorldConfig): PhysicsWorld {

    const { environment, design } = config;

    const engine = new R.World(scaled(environment.gravity));

    const world: PhysicsWorld = {
        config,
        [internal]: {
            engine,
            placements: new Map(),
            solids: [],
            queue: new R.EventQueue(true),
            step: 0,
            substeps: 1,
            drives: new Map(),
            torque: 0,
            work: 0,
            contacts: 0,
            environmentIds: new Map(),
            environmentContacts: new Set(),
            contactPairs: new Map(),
            forces: new Map(),
            velocity: { x: 0, y: 0, z: 0 },
            acceleration: 0,
            buried: [],
        },
    };

    try {

        // Refresh motors, torque and contacts together: repeated solver steps with a single
        // motor impulse leave a wheel coasting between corrections.
        engine.numSolverIterations = 1;
        engine.numInternalPgsIterations = 24;

        // Resting parts may overlap by 0.02 mm, and contacts are prepared 0.2 mm ahead.
        engine.integrationParameters.allowedLinearError = 0.002;
        engine.integrationParameters.predictionDistance = 0.02;
        refine(world, STEP);

        const surroundings: R.Collider[] = [];

        for (const object of environment.objects) {

            const { rotation } = object.transform;

            const { x, y, z } = scaled(object.transform.position);

            const desc = shape(object.shape, false)
                .setTranslation(x + OFF_CENTRE.x, y, z + OFF_CENTRE.z)
                .setRotation(rotation);

            // Without an explicit coefficient the Rapier default (0.5) applies, as before.
            const collider = engine.createCollider(object.friction === undefined ? desc : desc.setFriction(object.friction));

            surroundings.push(collider);
            active(world).environmentIds.set(collider.handle, object.id);
        }

        for (const group of rigidGroups(design.parts, design.joints)) createBody(world, group);

        for (const joint of design.joints) createJoint(world, joint);

        const state = active(world);

        state.separation = separate({ engine, solids: state.solids, joints: design.joints, surface });

        const inside = ({ dynamic, collider }: Solid) => dynamic && surroundings.some((other) => (collider.contactCollider(other, 0)?.distance ?? 0) < -BURIED);

        state.buried = design.parts.filter(({ id }) => state.solids.some((solid) => solid.part.id === id && inside(solid))).map(({ id }) => id);

        return world;
    } catch (error) {

        engine.free();
        throw error;
    }
}

function frame(world: PhysicsWorld): SimulationFrame {

    const state = active(world);

    const transforms = Object.fromEntries(Array.from(state.placements.keys(), (id) => [id, getTransform(world, id)]));

    const measurements = [
        { metric: 'motorTorque', value: state.torque, unit: 'N·m' },
        { metric: 'motorWork', value: state.work, unit: 'J' },
        { metric: 'contacts', value: state.contacts, unit: '1' },
    ];

    const tracked = world.config.config.trackPartId;

    if (tracked) {

        const omega = getVelocity(world, tracked).angular;

        measurements.push(
            { metric: 'speed', value: Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z), unit: 'm/s' },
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
    push(world);

    for (let i = 0; i < state.substeps; i++) {

        for (const motor of state.drives.values()) {

            const { work, torque } = drive(motor, timeStep / state.substeps);

            state.work += work / TORQUE;
            state.torque = Math.max(state.torque, torque / TORQUE);
        }

        state.engine.step(state.queue, state.separation?.hooks);
    }

    const lost = [...state.placements].filter(([, { body }]) => !Number.isFinite(body.translation().x + body.rotation().w)).map(([id]) => id);

    if (lost.length)
        throw new DesignFormatError(
            `The simulation broke down after ${((state.step + 1) * timeStep).toFixed(1)} s at ${lost.slice(0, 6).join(', ')}. Check for parts that overlap, for joints that fight each other in a closed loop and for motors far too strong for their part.`,
        );

    if (trackPartId) {

        const v = getVelocity(world, trackPartId).linear;

        const { velocity } = state;

        // A turn or a bounce accelerates a part without changing its speed.
        state.acceleration = Math.hypot(v.x - velocity.x, v.y - velocity.y, v.z - velocity.z) / timeStep;
        state.velocity = v;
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

                    const a = state.separation?.owner(collider);

                    const b = state.separation?.owner(other);

                    if (a && b) state.contactPairs.set(a + ':' + b, [a, b]);
                });
        }),
    );
    state.step++;

    return frame(world);
}

/** What a run produced, for callers that step the world themselves. */
function result(world: PhysicsWorld, frames: SimulationFrame[]): SimulationResult {

    const { contactPairs, separation, buried } = active(world);

    const { config, design } = world.config;

    const passThrough = separation?.passThrough ?? [];

    const tracked = design.parts.find((part) => part.id === config.trackPartId);

    return {
        config,
        frames,
        contactPairs: Array.from(contactPairs.values()),
        ...(passThrough.length ? { passThrough } : {}),
        ...(buried.length ? { buried } : {}),
        ...(tracked ? { trackedMiddle: meshMiddle(tracked.mesh) } : {}),
    };
}

function simulate(world: PhysicsWorld): SimulationResult {

    const { config } = world.config;

    active(world).contactPairs.clear();

    const frames = [frame(world)];

    for (let i = 0; i < config.steps; i++) frames.push(step(world));

    return result(world, frames);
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

    return result(world, frames);
}

function dispose(world: PhysicsWorld) {

    world[internal]?.queue.free();
    world[internal]?.engine.free();
    world[internal] = null;
}

function reset(world: PhysicsWorld) {

    const previous = active(world);

    world[internal] = createWorld(world.config)[internal];
    previous.queue.free();
    previous.engine.free();
}

/** Splits each output step so that no solver step is longer than `longest` seconds. */
function refine(world: PhysicsWorld, longest: number) {

    const state = active(world);

    const { timeStep } = world.config.config;

    state.substeps = Math.max(state.substeps, Math.ceil(timeStep / longest - 1e-9));
    state.engine.timestep = timeStep / state.substeps;
}

function configureMotor(world: PhysicsWorld, jointId: string, motor: Motor): void {

    const joint = world.config.design.joints.find((item) => item.id === jointId);

    if (joint?.type !== 'revolute') throw new Error('Motor requires a revolute joint');

    if (world.config.config.timeStep > 1 / 8) throw new RangeError('Motor simulation requires a timestep of 1/8 s or smaller');

    const a = lookup(world, joint.partA);

    const b = lookup(world, joint.partB);

    if (a.body.isFixed() || b.body.isFixed()) refine(world, FIXED_DRIVE_STEP);

    active(world).drives.set(jointId, {
        a: a.body,
        b: b.body,
        axis: rotate(joint.axis, a.offset.rotation),
        motor: { ...motor, maxTorque: motor.maxTorque * TORQUE },
        loadImpulse: 0,
    });
}

function releaseMotor(world: PhysicsWorld, jointId: string): void {

    const state = active(world);

    if (!state.drives.delete(jointId)) throw new Error('No motor is driving ' + jointId);
}

/** Adds a part to a world that is already running, next to everything that moves in it. */
function addBody(world: PhysicsWorld, part: Part) {

    const { solids, separation } = active(world);

    const known = solids.length;

    createBody(world, [part]);

    for (const solid of solids.slice(known)) separation?.adopt(solid);
}

/** Pushes a part in a world direction, in newtons, until the force is cleared. */
function applyForce(world: PhysicsWorld, partId: string, force: Vector3): void {

    lookup(world, partId);
    active(world).forces.set(partId, { ...force });
}

function clearForce(world: PhysicsWorld, partId: string): void {

    const { body } = lookup(world, partId);

    active(world).forces.delete(partId);
    body.resetForces(true);
}

/** Rapier keeps a force on a body, so each step sets them again: rigidly joined parts share one body. */
function push(world: PhysicsWorld) {

    const pushed = Array.from(active(world).forces, ([id, force]) => ({ ...lookup(world, id), force: scaled(force) }));

    for (const { body } of pushed) body.resetForces(true);

    for (const { body, middle, force } of pushed) {

        if (!middle) {

            body.addForce(force, true);
            continue;
        }

        const { x, y, z } = body.translation();

        const arm = rotate(middle, body.rotation());

        body.addForceAtPoint(force, { x: x + arm.x, y: y + arm.y, z: z + arm.z }, true);
    }
}

export const $$world = { initialize, create: createWorld, step, simulate, stream, result, reset, dispose } as const;
export const $$body = { create: addBody, getTransform, getVelocity, applyForce, clearForce } as const;
export const $$joint = { configureMotor, releaseMotor } as const;
export { $$stress, type StressAnswer, type StressProblem } from './stress/index.ts';
