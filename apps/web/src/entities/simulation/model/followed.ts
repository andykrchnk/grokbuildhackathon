import type { SimulationFrame, SimulationResult } from '@repo/types';

const followed = new WeakMap<SimulationResult, string | undefined>();

/**
 * The part the camera follows. In a vehicle every part travels and the body takes the shortest way,
 * because points on a wheel also go around. In a machine that stands, a fixed part has no way at all.
 */
export function followedPart(result: SimulationResult) {

    if (followed.has(result)) return followed.get(result);

    const ways = new Map<string, number>();

    // Sixty poses tell the ways apart without reading every part of thousands of frames.
    const stride = Math.max(1, Math.floor(result.frames.length / 60));

    for (let i = stride; i < result.frames.length; i += stride) {

        for (const [id, { position }] of Object.entries(result.frames[i]!.transforms)) {

            const before = result.frames[i - stride]!.transforms[id]?.position ?? position;

            ways.set(id, (ways.get(id) ?? 0) + Math.hypot(position.x - before.x, position.z - before.z));
        }
    }

    const part = result.config.trackPartId === 'chassis' ? 'chassis' : [...ways].sort(([, a], [, b]) => a - b)[0]?.[0];

    followed.set(result, part);

    return part;
}

export interface LiveFrame {
    time: number;
    transforms: SimulationFrame['transforms'];
}

/** A pose the agent's simulation just reached, with where its run began and how far each part has come. */
export interface LivePose extends LiveFrame {
    start: LiveFrame['transforms'];
    ways: Record<string, number>;
    followed: string | undefined;
}

/** The same choice as above while the poses still arrive one by one. */
export function trackLive(before: LivePose | null, frame: LiveFrame): LivePose {

    if (!before || frame.time < before.time) return { ...frame, start: frame.transforms, ways: {}, followed: undefined };

    const ways = Object.fromEntries(
        Object.entries(frame.transforms).map(([id, { position }]) => {

            const from = before.transforms[id]?.position ?? position;

            return [id, (before.ways[id] ?? 0) + Math.hypot(position.x - from.x, position.z - from.z)];
        }),
    );

    const [least] = Object.entries(ways).sort(([, a], [, b]) => a - b);

    const current = before.followed === undefined ? undefined : ways[before.followed];

    // Parts of one body are nearly level; staying with one keeps the camera from twitching between them.
    const followed = least && (current === undefined || least[1] < current * 0.8) ? least[0] : before.followed;

    return { ...frame, start: before.start, ways, followed };
}
