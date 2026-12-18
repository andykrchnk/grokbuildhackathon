import {
    NotImplementedError,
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
    readonly handle: unique symbol;
}
export interface PhysicsWorld {
    readonly handle: unique symbol;
}
export interface WorldConfig {
    runtime: PhysicsRuntime;
    environment: Environment;
    design: CompiledDesign;
    config: SimulationConfig;
}
async function initialize(): Promise<PhysicsRuntime> {

    throw new NotImplementedError('Physics runtime initialization');
}

function createWorld(config: WorldConfig): PhysicsWorld {

    throw new NotImplementedError('Physics world creation');
}

function step(world: PhysicsWorld): SimulationFrame {

    throw new NotImplementedError('Physics step');
}

function simulate(world: PhysicsWorld): SimulationResult {

    throw new NotImplementedError('Simulation');
}

function reset(world: PhysicsWorld): void {

    throw new NotImplementedError('World reset');
}

function dispose(world: PhysicsWorld): void {

    throw new NotImplementedError('World disposal');
}

function createBody(world: PhysicsWorld, part: Part): void {

    throw new NotImplementedError('Body creation');
}

function getTransform(world: PhysicsWorld, partId: string): Transform {

    throw new NotImplementedError('Body transform');
}

function getVelocity(world: PhysicsWorld, partId: string): { linear: Vector3; angular: Vector3 } {

    throw new NotImplementedError('Body velocity');
}

function createJoint(world: PhysicsWorld, joint: Joint): void {

    throw new NotImplementedError('Joint creation');
}

function configureMotor(world: PhysicsWorld, jointId: string, motor: Motor): void {

    throw new NotImplementedError('Motor configuration');
}

export const $$world = { initialize, create: createWorld, step, simulate, reset, dispose } as const;
export const $$body = { create: createBody, getTransform, getVelocity } as const;
export const $$joint = { create: createJoint, configureMotor } as const;
