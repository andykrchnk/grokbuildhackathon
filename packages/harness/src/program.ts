import {
    DesignFormatError,
    ExperimentProgramZod,
    SimulationResultZod,
    expandedCount,
    type CompiledDesign,
    type Environment,
    type ExperimentOperation,
    type ExperimentProgram,
    type Part,
    type SimulationFrame,
    type SimulationPhase,
    type SimulationResult,
} from '@repo/types';
import { $$body, $$joint, $$world, type PhysicsWorld } from '@repo/physics';

function boxPart({
    partId,
    size,
    position,
    density,
    friction,
}: {
    partId: string;
    size: { x: number; y: number; z: number };
    position: { x: number; y: number; z: number };
    density: number;
    friction: number;
}): Part {

    const hx = size.x / 2,
        hy = size.y / 2,
        hz = size.z / 2;

    return {
        id: partId,
        name: partId,
        material: { name: 'Workpiece', density, friction },
        motion: 'dynamic',
        transform: { position, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        mesh: {
            vertices: [
                { x: -hx, y: -hy, z: -hz },
                { x: hx, y: -hy, z: -hz },
                { x: hx, y: hy, z: -hz },
                { x: -hx, y: hy, z: -hz },
                { x: -hx, y: -hy, z: hz },
                { x: hx, y: -hy, z: hz },
                { x: hx, y: hy, z: hz },
                { x: -hx, y: hy, z: hz },
            ],
            triangles: [
                [0, 2, 1],
                [0, 3, 2],
                [4, 5, 6],
                [4, 6, 7],
                [0, 1, 5],
                [0, 5, 4],
                [1, 2, 6],
                [1, 6, 5],
                [2, 3, 7],
                [2, 7, 6],
                [3, 0, 4],
                [3, 4, 7],
            ],
        },
        colliders: [{ type: 'box', size }],
    };
}

function stepsFor(seconds: number, timeStep: number) {

    const steps = Math.round(seconds / timeStep);

    if (steps < 1) throw new DesignFormatError('Operation is shorter than one timestep');

    return steps;
}

function expand(operations: ExperimentOperation[]): ExperimentOperation[] {

    if (expandedCount(operations) > 64) throw new DesignFormatError('Expanded program exceeds 64 operations');

    return operations.flatMap((operation) => (operation.type === 'repeat' ? Array.from({ length: operation.count }, () => expand(operation.operations)).flat() : [operation]));
}

function snapshot(world: PhysicsWorld, ids: string[], step: number): SimulationFrame {

    return {
        step,
        transforms: Object.fromEntries(ids.map((id) => [id, $$body.getTransform(world, id)])),
        measurements: [],
    };
}

async function runProgram({ design, environment, program }: { design: CompiledDesign; environment: Environment; program: ExperimentProgram }): Promise<SimulationResult> {

    const parsed = ExperimentProgramZod.parse(program);

    const operations = expand(parsed.operations);

    const schedule = operations.map((operation) => ('seconds' in operation ? stepsFor(operation.seconds, parsed.timeStep) : 0));

    const steps = schedule.reduce((sum, count) => sum + count, 0);

    if (steps > 12000) throw new DesignFormatError('Simulation exceeds the playback budget.');

    if (parsed.trackPartId && !design.parts.some((part) => part.id === parsed.trackPartId)) throw new DesignFormatError('Tracked body must exist at the start of the program');

    const probes = parsed.probes ?? [];

    const probedBodies = new Set(probes.flatMap(({ partA, partB }) => [partA, partB]));

    const ids = design.parts.map((part) => part.id);

    for (const id of probedBodies) {

        if (!ids.includes(id) && !operations.some((op) => op.type === 'spawn' && op.partId === id)) throw new DesignFormatError('Unknown probe body: ' + id);
    }

    const runtime = await $$world.initialize();

    const config = { timeStep: parsed.timeStep, steps, trackPartId: parsed.trackPartId };

    const world = $$world.create({ runtime, design, environment, config });

    function sample(frame: SimulationFrame) {

        if (!probes.length) return frame;

        // A missing body has no observation until its spawn phase.
        const active = probes.filter(({ partA, partB }) => ids.includes(partA) && ids.includes(partB));

        frame.forces = Object.fromEntries(active.map(({ id, partA, partB }) => [id, $$body.contactForce(world, partA, partB)]));
        frame.velocities = Object.fromEntries(ids.filter((id) => probedBodies.has(id)).map((id) => [id, $$body.getVelocity(world, id).linear]));

        return frame;
    }

    const frames: SimulationFrame[] = [];

    const phases: SimulationPhase[] = [];

    try {

        frames.push(sample(snapshot(world, ids, 0)));

        let step = 0;

        for (const [index, operation] of operations.entries()) {

            const startStep = step;

            if (operation.type === 'drive') $$joint.configureMotor(world, operation.jointId, operation.motor);

            if (operation.type === 'servo') $$joint.servo(world, operation.jointId, operation.target, operation.gain, operation.damping, operation.limit);

            if (operation.type === 'release') $$joint.releaseMotor(world, operation.jointId);

            if (operation.type === 'spawn') {

                if (ids.includes(operation.partId)) throw new DesignFormatError('Duplicate body ID');

                $$body.create(world, boxPart(operation));
                ids.push(operation.partId);
                frames[frames.length - 1] = sample({
                    ...frames[frames.length - 1],
                    transforms: { ...frames[frames.length - 1].transforms, [operation.partId]: $$body.getTransform(world, operation.partId) },
                });
            }

            if (operation.type === 'torque') $$body.applyTorque(world, operation.partId, operation.torque);

            if (operation.type === 'force') $$body.applyForce(world, operation.partId, operation.force);

            for (let i = 0; i < schedule[index]; i++) {

                const frame = $$world.step(world);

                frames.push(sample(frame));
                step = frame.step;
            }

            if (operation.type === 'torque') $$body.clearTorque(world, operation.partId);

            if (operation.type === 'force') $$body.clearForce(world, operation.partId);

            phases.push({ id: 'phase-' + index, startStep, endStep: step });
        }

        if (frames.length !== steps + 1 || frames.some((frame, index) => frame.step !== index)) throw new DesignFormatError('Incomplete simulation');

        if (parsed.trackPartId && frames.some((frame) => !frame.transforms[parsed.trackPartId!])) throw new DesignFormatError('Tracked body missing');

        if (phases.some((phase) => phase.endStep < phase.startStep || phase.endStep > steps)) throw new DesignFormatError('Invalid phase bounds');

        return SimulationResultZod.parse({ config, frames, phases });
    } finally {

        $$world.dispose(world);
    }
}

export const $$program = { run: runProgram, boxPart } as const;
