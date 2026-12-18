import { DesignFormatError, type ExperimentInput, type CompiledDesign } from '@repo/types';

const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function number(value: string) {

    return numbers.includes(value) ? numbers.indexOf(value) : Number(value);
}

// Only opt into automatic runs when both a distance and a deadline are explicit.
export function plan(input: ExperimentInput): ExperimentInput {

    if (input.objectives.length || input.task.simulation || input.environment.objects.length) return input;

    const text = input.task.requirements.toLowerCase();

    if (!/\b(vehicle|rover|car|buggy|cart)\b/.test(text) || !/\b(drive|drives|travel|travels|move|moves|cover|covers|go|goes)\b/.test(text)) return input;

    const distance = text.match(/\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:m|metres?|meters?)\b(?!\/)/);

    const deadline = text.match(/\b(?:within|in|over|by|under)\s+(\d+(?:\.\d+)?|[a-z]+)\s*(?:s|secs?|seconds?)\b/);

    if (!distance || !deadline) return input;

    const metres = number(distance[1]),
        seconds = number(deadline[1]);

    if (!(metres > 0 && metres <= 100 && seconds >= 0.1 && seconds <= 30)) return input;

    const tilt = Number(text.match(/\btilt[^\d]{0,20}(\d+(?:\.\d+)?)\s*(?:°|deg)/)?.[1] ?? 30);

    const drift = text.match(/(?:drift|deviat(?:e|ion))[^\d]{0,20}(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)\b/);

    return {
        task: { ...input.task, simulation: { trackPartId: 'chassis', timeStep: 1 / 120, steps: Math.round(120 * seconds) } },
        environment: {
            gravity: { x: 0, y: -9.81, z: 0 },
            objects: [
                { id: 'ground', shape: { type: 'box', size: { x: 300, y: 0.2, z: 40 } }, transform: { position: { x: 0, y: -0.1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } },
            ],
        },
        objectives: [
            { id: 'distance', metric: 'forwardDistance', operator: 'atLeast', target: metres, unit: 'm' },
            { id: 'upright', metric: 'maximumTilt', operator: 'atMost', target: tilt, unit: 'deg' },
            ...(drift ? [{ id: 'drift', metric: 'lateralDrift', operator: 'atMost' as const, target: Number(drift[1]), unit: 'm' }] : []),
        ],
    };
}

export function validateVehicle(design: CompiledDesign) {

    const chassis = design.parts.find((part) => part.id === 'chassis');

    if (!chassis || design.parts.some((part) => part.motion !== 'dynamic'))
        throw new DesignFormatError('Use a dynamic chassis with id chassis and dynamic wheels. The harness supplies the ground.');

    if (!design.joints.some((j) => j.type === 'revolute' && j.motor)) throw new DesignFormatError('Attach a motor to a revolute wheel joint.');

    const connected = new Set(['chassis']);

    for (let i = 0; i < design.parts.length; i++) {

        for (const { partA, partB } of design.joints) {

            if (connected.has(partA)) connected.add(partB);

            if (connected.has(partB)) connected.add(partA);
        }
    }

    if (connected.size !== design.parts.length) throw new DesignFormatError('Connect every vehicle part to the chassis.');

    let lowest = Infinity;

    for (const {
        mesh,
        transform: { rotation: q, position: p },
    } of design.parts) {

        for (const v of mesh.vertices) {

            const y = p.y + 2 * (q.x * q.y + q.w * q.z) * v.x + (1 - 2 * (q.x * q.x + q.z * q.z)) * v.y + 2 * (q.y * q.z - q.x * q.w) * v.z;

            lowest = Math.min(lowest, y);
        }
    }

    if (lowest < -0.001 || lowest > 0.02) throw new DesignFormatError('Position wheels within 0–20 mm above ground Y=0, without penetration.');
}
