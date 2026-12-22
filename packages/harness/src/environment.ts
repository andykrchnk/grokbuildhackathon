import {
    EnvironmentSpecZod,
    EnvironmentZod,
    gravityPresets,
    type Environment,
    type EnvironmentFeature,
    type EnvironmentObject,
    type EnvironmentShape,
    type EnvironmentSpec,
    type EnvironmentSpecInput,
    type Vector3,
} from '@repo/types';

// Turns a bounded environment description into fixed physics geometry. Pure and
// deterministic: the same spec always yields the same objects, IDs and numbers.

const GROUND_THICKNESS = 0.2;

const BUMP_PROFILE_POINTS = 7;

const degrees = Math.PI / 180;

// Micrometre precision keeps the JSON readable and identical across runs.
const round = (value: number) => Math.round(value * 1e6) / 1e6 + 0;

const vector = (x: number, y: number, z: number): Vector3 => ({ x: round(x), y: round(y), z: round(z) });

/** Small seeded PRNG (mulberry32), so jittered terrain is reproducible. */
function random(seed: number) {

    let state = seed >>> 0;

    return () => {

        state = (state + 0x6d2b79f5) >>> 0;

        let t = state;

        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Places local feature coordinates (x along the heading, y up, z across) in the world. */
function frame(feature: { x: number; z: number; headingDeg: number }) {

    const angle = feature.headingDeg * degrees;

    const cos = Math.cos(angle),
        sin = Math.sin(angle);

    // A turn about +Y by the heading: +X goes to (cos, 0, -sin).
    const rotation = { x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) };

    return {
        rotation,
        at: (x: number, y: number, z: number) => vector(feature.x + x * cos + z * sin, y, feature.z - x * sin + z * cos),
    };
}

const box = (x: number, y: number, z: number): EnvironmentShape => ({ type: 'box', size: vector(x, y, z) });

function objectsOf(feature: EnvironmentFeature, id: string): Omit<EnvironmentObject, 'friction' | 'color'>[] {

    const identity = { x: 0, y: 0, z: 0, w: 1 };

    if (feature.type === 'ground') {

        return [{ id, shape: box(feature.length, GROUND_THICKNESS, feature.width), transform: { position: vector(0, -GROUND_THICKNESS / 2, 0), rotation: identity } }];
    }

    if (feature.type === 'obstacle') {

        if (feature.shape === 'sphere') {

            return [
                {
                    id,
                    shape: { type: 'sphere', radius: round(feature.radius) },
                    transform: { position: vector(feature.x, feature.elevation + feature.radius, feature.z), rotation: identity },
                },
            ];
        }

        const { at, rotation } = frame(feature);

        const { size } = feature;

        return [{ id, shape: box(size.x, size.y, size.z), transform: { position: at(0, feature.elevation + size.y / 2, 0), rotation } }];
    }

    const { at, rotation } = frame(feature);

    // A solid block resting on the ground, given its local centre along the heading.
    const block = (key: string, centre: number, length: number, height: number, width: number) => ({
        id: key,
        shape: box(length, height, width),
        transform: { position: at(centre, height / 2, 0), rotation },
    });

    if (feature.type === 'wall') return [block(id, 0, feature.thickness, feature.height, feature.width)];

    if (feature.type === 'ramp') {

        const { length, width, landing } = feature;

        const slope = feature.angleDeg * degrees;

        const rise = length * Math.sin(slope);

        const run = length * Math.cos(slope);

        const thickness = Math.min(0.2, Math.max(0.02, 0.05 * length));

        // The driving surface is a plank tilted by the slope about the heading's
        // cross axis: box contacts stay stable even for a design placed exactly
        // on it. Its top face starts on the ground at (x, z).
        const tilt = { s: Math.sin(slope / 2), c: Math.cos(slope / 2) };

        const plank = {
            id,
            shape: box(length, thickness, width),
            transform: {
                position: at(run / 2 + (thickness / 2) * Math.sin(slope), rise / 2 - (thickness / 2) * Math.cos(slope), 0),
                // Heading turn about +Y, then the slope about local +Z.
                rotation: { x: rotation.y * tilt.s, y: rotation.y * tilt.c, z: rotation.w * tilt.s, w: rotation.w * tilt.c },
            },
        };

        const objects: Omit<EnvironmentObject, 'friction' | 'color'>[] = [plank];

        // A solid wedge fills the space below, recessed inside the plank so nothing rests on its face.
        const recess = thickness / 2;

        const front = recess / Math.sin(slope);

        const top = rise - recess / Math.cos(slope);

        if (top > 0.001 && run - front > 0.001) {

            const half = width / 2;

            const points = [
                [front, 0, -half],
                [front, 0, half],
                [run, 0, -half],
                [run, 0, half],
                [run, top, -half],
                [run, top, half],
            ].map(([x, y, z]) => vector(x, y, z));

            objects.push({ id: id + '-support', shape: { type: 'convexHull', points }, transform: { position: at(0, 0, 0), rotation } });
        }

        if (landing > 0) objects.push(block(id + '-landing', run + landing / 2, landing, rise, width));

        return objects;
    }

    if (feature.type === 'stairs') {

        const { steps, rise, run, width, landing } = feature;

        const blocks = Array.from({ length: steps }, (_, index) => block(`${id}-step-${index + 1}`, (index + 0.5) * run, run, (index + 1) * rise, width));

        return landing > 0 ? [...blocks, block(id + '-landing', steps * run + landing / 2, landing, steps * rise, width)] : blocks;
    }

    // Bumps: parabolic humps across the path, each a convex prism standing on y = 0.
    const next = random(feature.seed);

    const depth = Math.min(0.6 * feature.spacing, Math.max(4 * feature.height, 0.02));

    const half = feature.width / 2;

    return Array.from({ length: feature.count }, (_, index) => {

        const height = feature.height * (1 + feature.jitter * (2 * next() - 1));

        const centre = (index + 0.5) * feature.spacing + feature.jitter * 0.25 * feature.spacing * (2 * next() - 1);

        const points = Array.from({ length: BUMP_PROFILE_POINTS }, (_, k) => {

            const t = -1 + (2 * k) / (BUMP_PROFILE_POINTS - 1);

            return [t * (depth / 2), height * (1 - t * t)] as const;
        }).flatMap(([x, y]) => [vector(x, y, -half), vector(x, y, half)]);

        return { id: `${id}-${index + 1}`, shape: { type: 'convexHull' as const, points }, transform: { position: at(centre, 0, 0), rotation } };
    });
}

function gravityOf(spec: EnvironmentSpec): Vector3 {

    if (typeof spec.gravity !== 'string') return vector(spec.gravity.x, spec.gravity.y, spec.gravity.z);

    return vector(0, -gravityPresets[spec.gravity], 0);
}

/** Builds fixed environment colliders from a spec. Features start on the ground (y = 0) and run along their heading. */
function buildEnvironment(input: EnvironmentSpecInput): Environment {

    const spec = EnvironmentSpecZod.parse(input);

    const counts = new Map<string, number>();

    const objects = spec.features.flatMap((feature) => {

        const index = (counts.get(feature.type) ?? 0) + 1;

        counts.set(feature.type, index);

        const friction = round(feature.friction ?? spec.groundFriction);

        return objectsOf(feature, `${feature.type}-${index}`).map((object) => ({ ...object, friction, ...(feature.color ? { color: feature.color } : {}) }));
    });

    return EnvironmentZod.parse({ gravity: gravityOf(spec), objects });
}

const fixed = (value: number) => Number(value.toPrecision(3));

function describe(feature: EnvironmentFeature) {

    const at =
        feature.type === 'ground'
            ? ''
            : ` at x ${fixed(feature.x)} m, z ${fixed(feature.z)} m` + (feature.type !== 'obstacle' || feature.shape === 'box' ? `, heading ${fixed(feature.headingDeg)}°` : '');

    switch (feature.type) {
        case 'ground':
            return `ground ${fixed(feature.length)} × ${fixed(feature.width)} m`;
        case 'ramp':
            return `ramp ${fixed(feature.angleDeg)}° × ${fixed(feature.length)} m rising ${fixed(feature.length * Math.sin(feature.angleDeg * degrees))} m${at}`;
        case 'stairs':
            return `stairs ${feature.steps} × ${fixed(feature.rise)} m rise, ${fixed(feature.run)} m run${at}`;
        case 'bumps':
            return `${feature.count} bumps ${fixed(feature.height)} m high every ${fixed(feature.spacing)} m${feature.jitter ? ` (jitter ${feature.jitter}, seed ${feature.seed})` : ''}${at}`;
        case 'wall':
            return `wall ${fixed(feature.width)} m wide, ${fixed(feature.height)} m high${at}`;
        case 'obstacle':
            return feature.shape === 'sphere'
                ? `sphere obstacle r ${fixed(feature.radius)} m${at}`
                : `box obstacle ${fixed(feature.size.x)} × ${fixed(feature.size.y)} × ${fixed(feature.size.z)} m${at}`;
    }
}

/** One-paragraph description of a built environment for the agent and the user. */
function summarize(input: EnvironmentSpecInput, environment: Environment) {

    const spec = EnvironmentSpecZod.parse(input);

    const { x, y, z } = environment.gravity;

    const gravity = typeof spec.gravity === 'string' ? `${spec.gravity} (${gravityPresets[spec.gravity]} m/s² down)` : `(${x}, ${y}, ${z}) m/s²`;

    const list = spec.features.length ? spec.features.map(describe).join('; ') : 'none (nothing to stand on)';

    return `Environment saved. Gravity ${gravity}. Ground friction ${spec.groundFriction}. Features: ${list}. ${environment.objects.length} fixed objects. Every later simulation uses it.`;
}

export const $$environment = { build: buildEnvironment, summarize } as const;
