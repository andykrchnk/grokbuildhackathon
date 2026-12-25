import { DesignFormatError, type EnvironmentObject, type SimulationResult, type ExperimentInput, type CompiledDesign, type Transform } from '@repo/types';

const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function number(value: string) {

    return numbers.includes(value) ? numbers.indexOf(value) : Number(value);
}

const slope = Math.PI / 12;

const rampStart = 1;

const platformStart = 3;

const rise = (platformStart - rampStart) * Math.tan(slope);

interface CourseSpec {
    width: number;
    sections: { run: number; angle: number; step: number; gap: number }[];
}
function course(metres: number, spec?: CourseSpec): EnvironmentObject[] {

    const thickness = 0.2;

    function surface(id: string, from: number, to: number, y: number, angle: number): EnvironmentObject {

        // Rotate about the centre, then offset along the normal so the top edges meet.
        return {
            id,
            shape: { type: 'box', size: { x: (to - from) / Math.cos(angle), y: thickness, z: spec?.width ?? 3 } },
            transform: {
                position: { x: (from + to + thickness * Math.sin(angle)) / 2, y: y - (thickness * Math.cos(angle)) / 2, z: 0 },
                rotation: { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) },
            },
        };
    }

    if (spec) {

        let x = rampStart,
            y = 0;

        const objects = [surface('ground', -2, x, 0, 0)];

        for (const [index, section] of spec.sections.entries()) {

            const angle = (section.angle * Math.PI) / 180;

            x += section.gap;
            y += section.step;

            const height = section.run * Math.tan(angle);

            objects.push(surface(index === 0 ? 'ramp' : 'section-' + index, x, x + section.run, y + height / 2, angle));
            x += section.run;
            y += height;
        }

        objects.push(surface('platform', x, Math.max(33, metres + 10), y, 0));

        return objects;
    }

    return [
        surface('ground', -2, rampStart, 0, 0),
        surface('ramp', rampStart, platformStart, rise / 2, slope),
        surface('platform', platformStart, Math.max(33, metres + 10), rise, 0),
    ];
}

/** How high the middle of a part's body is in the world. Its origin says nothing about that: it can lie anywhere, such as on the ground below the part. */
function middleHeight({ mesh }: Pick<CompiledDesign['parts'][number], 'mesh'>, { position, rotation: q }: Transform) {

    const [x, y, z] = (['x', 'y', 'z'] as const).map((axis) => {

        let low = Infinity,
            high = -Infinity;

        for (const vertex of mesh.vertices) {

            low = Math.min(low, vertex[axis]);
            high = Math.max(high, vertex[axis]);
        }

        return (low + high) / 2;
    });

    return position.y + 2 * (q.x * q.y + q.w * q.z) * x + (1 - 2 * (q.x * q.x + q.z * q.z)) * y + 2 * (q.y * q.z - q.x * q.w) * z;
}

/** How far the chassis got onto the platform at the end, or 0 when it did not climb the course or its body is not above the platform. */
export function platformTravel({ frames }: SimulationResult, objects: EnvironmentObject[], { parts }: Pick<CompiledDesign, 'parts'>) {

    const platform = objects.find((o) => o.id === 'platform');

    const chassis = parts.find((part) => part.id === 'chassis');

    if (platform?.shape.type !== 'box' || !chassis) return 0;

    const rise = platform.transform.position.y + platform.shape.size.y / 2;

    const platformStart = platform.transform.position.x - platform.shape.size.x / 2;

    const finish = frames[frames.length - 1];

    const pose = finish.transforms.chassis;

    if (
        !frames.some((f) => f.environmentContacts?.some((id) => id === 'ramp' || id.startsWith('section-'))) ||
        !finish.environmentContacts?.includes('platform') ||
        middleHeight(chassis, pose) < rise
    )
        return 0;

    return Math.max(0, pose.position.x - platformStart);
}

const LENGTH = /\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:m|metres?|meters?)\b(?!\/)/g;

const TRAVEL = /\b(drive|drives|travel|travels|move|moves|cover|covers|go|goes)\b/;

const OBSTACLE = '(?:gap|step|stair|ramp|slope|incline|hill|bump|ditch|ridge|obstacle|platform)s?';

/** What follows a length that says how large something is: "1 m long", "a 0.3 m gap". */
const SIZE_AFTER = new RegExp('^[ -]*(?:long|wide|tall|high|deep|thick|' + OBSTACLE + ')\\b');

/** What stands before one: "a length of 1 m", "a step of 0.2 m", "drift under 0.5 m". */
const SIZE_BEFORE = new RegExp('\\b(?:length|width|height|wheelbase|' + OBSTACLE + ') of $|(?:drift|deviat)[^\\d]{0,20}$');

/** The metres to travel: the first length after "travels" that is not the size of something, or else the first such length at all. */
function readDistance(text: string) {

    const lengths = [...text.matchAll(LENGTH)].map(({ 0: { length }, 1: value, index }) => ({
        value: number(value),
        index,
        isSize: SIZE_AFTER.test(text.slice(index + length)) || SIZE_BEFORE.test(text.slice(0, index)),
    }));

    const travelled = lengths.filter(({ index }) => index > text.search(TRAVEL));

    // "Drives along a 5 m long track" gives the distance as a size.
    return (travelled.find(({ isSize }) => !isSize) ?? lengths.find(({ isSize }) => !isSize) ?? travelled.at(0))?.value;
}

/** How far a vehicle has to travel and in how many seconds, or why the request leaves that open. */
export function readTrip(requirements: string): { metres: number; seconds: number } | { problem: string } {

    const text = requirements.toLowerCase();

    if (!/\b(vehicle|rover|car|buggy|cart)\b/.test(text) || !TRAVEL.test(text)) return { problem: 'the request does not say that a vehicle drives or travels.' };

    const metres = readDistance(text);

    if (metres === undefined) return { problem: 'the request gives no distance to travel, such as 5 m.' };

    const deadline = text.match(/\b(?:within|in|over|by|under)\s+(\d+(?:\.\d+)?|[a-z]+)\s*(?:s|secs?|seconds?)\b/);

    const seconds = deadline ? number(deadline[1]) : NaN;

    if (Number.isNaN(seconds)) return { problem: 'the request gives no time limit, such as 20 seconds.' };

    if (!(metres > 0 && metres <= 100)) return { problem: `the distance is ${metres} m, but it has to be above 0 and at most 100 m.` };

    if (!(seconds >= 0.1 && seconds <= 30)) return { problem: `the time limit is ${seconds} s, but it has to be at least 0.1 and at most 30 s.` };

    return { metres, seconds };
}

// Only opt into automatic runs when both a distance and a deadline are explicit.
export function plan(input: ExperimentInput, spec?: CourseSpec): ExperimentInput {

    if (input.objectives.length || input.task.simulation || input.environment.objects.length) return input;

    const trip = readTrip(input.task.requirements);

    if ('problem' in trip) return input;

    const { metres, seconds } = trip;

    const text = input.task.requirements.toLowerCase();

    const ramp = Boolean(spec) || /\b(?:ramp|slope|incline)\b/.test(text);

    // Other terrain requests must not silently receive flat-ground scores.
    if (
        !spec &&
        ramp &&
        !/\b15(?:\.0+)?[ -]*(?:°|deg(?:ree)?s?\b)\s*(?:ramp|slope|incline)\b|\b(?:ramp|slope|incline)\s+(?:(?:at|of)\s+)?15(?:\.0+)?[ -]*(?:°|deg(?:ree)?s?\b)/.test(text)
    )
        return input;

    const tilt = Number(text.match(/\btilt[^\d]{0,20}(\d+(?:\.\d+)?)\s*(?:°|deg)/)?.[1] ?? 30);

    const drift = text.match(/(?:drift|deviat(?:e|ion))[^\d]{0,20}(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)\b/);

    return {
        task: { ...input.task, simulation: { trackPartId: 'chassis', timeStep: 1 / 120, steps: Math.round(120 * seconds) } },
        environment: {
            gravity: { x: 0, y: -9.81, z: 0 },
            objects: ramp
                ? course(metres, spec)
                : [
                      {
                          id: 'ground',
                          shape: { type: 'box', size: { x: 300, y: 0.2, z: 40 } },
                          transform: { position: { x: 0, y: -0.1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
                      },
                  ],
        },
        objectives: [
            { id: 'distance', metric: 'forwardDistance', operator: 'atLeast', target: metres, unit: 'm' },
            { id: 'upright', metric: 'maximumTilt', operator: 'atMost', target: tilt, unit: 'deg' },
            ...(ramp ? [{ id: 'platform', metric: 'platformTravel', operator: 'atLeast' as const, target: 0.3, unit: 'm' }] : []),
            ...(drift ? [{ id: 'drift', metric: 'lateralDrift', operator: 'atMost' as const, target: Number(drift[1]), unit: 'm' }] : []),
        ],
    };
}

/** What a design asked to be a four-bar mechanism still misses. Empty for every other request. */
export function fourBarProblems({ parts, joints }: Pick<CompiledDesign, 'parts' | 'joints'>, requirements: string) {

    if (!/\bfour[ -]bar\b/i.test(requirements)) return [];

    const problems: string[] = [];

    const hinges = joints.filter((joint) => joint.type === 'revolute');

    if (hinges.length < 4) problems.push('Complete all four hinges of the four-bar mechanism.');

    if (/wiper/i.test(requirements) && !hinges.some((hinge) => hinge.motor)) problems.push('Drive the crank with a revolute motor.');

    const linked = new Set(parts.filter((part) => part.motion === 'fixed').map((part) => part.id));

    // Nothing is fixed when the mechanism rides on something that moves, such as a car's suspension.
    if (!linked.size) return problems;

    for (let size = 0; size !== linked.size;) {

        size = linked.size;

        for (const { partA, partB } of joints) {

            if (linked.has(partA)) linked.add(partB);

            if (linked.has(partB)) linked.add(partA);
        }
    }

    // A part without any joint is not part of the mechanism: a load it lifts, or a wall next to it.
    const jointed = new Set(joints.flatMap(({ partA, partB }) => [partA, partB]));

    for (const { id } of parts) if (jointed.has(id) && !linked.has(id)) problems.push('Connect ' + id + ' to the linkage and its fixed support.');

    return problems;
}

export function validateVehicle(design: CompiledDesign, options: { ramp: boolean; width: number }) {

    const chassis = design.parts.find((part) => part.id === 'chassis');

    if (!chassis || design.parts.some((part) => part.motion !== 'dynamic'))
        throw new DesignFormatError('Use a dynamic chassis with id chassis and dynamic wheels. The harness supplies the ground.');

    if (options.ramp && Math.hypot(chassis.transform.position.x, chassis.transform.position.z) > 0.01)
        throw new DesignFormatError('Start the chassis at X=0 and Z=0 before the ramp.');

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

            if (options.ramp) {

                const x = p.x + (1 - 2 * (q.y * q.y + q.z * q.z)) * v.x + 2 * (q.x * q.y - q.w * q.z) * v.y + 2 * (q.x * q.z + q.w * q.y) * v.z;

                const z = p.z + 2 * (q.x * q.z - q.w * q.y) * v.x + 2 * (q.y * q.z + q.w * q.x) * v.y + (1 - 2 * (q.x * q.x + q.y * q.y)) * v.z;

                if (x >= rampStart || x <= -2 || Math.abs(z) >= options.width / 2)
                    throw new DesignFormatError('Fit the rover on the launch pad before the ramp (-2 < X < 1 and inside the track width).');
            }

            lowest = Math.min(lowest, y);
        }
    }

    if (lowest < -0.001 || lowest > 0.02) throw new DesignFormatError('Position wheels within 0–20 mm above ground Y=0, without penetration.');
}
