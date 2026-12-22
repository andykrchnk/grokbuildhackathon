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

type Transforms = SimulationFrame['transforms'];

/** A moment between two recorded poses. */
export interface Pose {
    from: Transforms;
    to: Transforms;
    fraction: number;
}

/** Where a part is at that moment. */
export function positionIn({ from, to, fraction }: Pose, part: string) {

    const a = from[part]?.position;

    if (!a) return undefined;

    const b = to[part]?.position ?? a;

    return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction, z: a.z + (b.z - a.z) * fraction };
}

export interface LiveFrame {
    time: number;
    transforms: Transforms;
}

/** The agent's simulation as its poses arrive, with where the run began and how far each part has come. */
export interface LivePose extends LiveFrame {
    start: Transforms;
    ways: Record<string, number>;
    followed: string | undefined;
    /** What the camera had gained when it changed to this part, so the change moves nothing. */
    gained: { x: number; y: number; z: number };
    /** The simulated time on screen, a moment behind the newest pose. */
    clock: number;
    shown: Pose;
    /** The poses from the one on screen to the newest. */
    trail: LiveFrame[];
}

const still = (transforms: Transforms): Pose => ({ from: transforms, to: transforms, fraction: 0 });

/** How far the followed part has come on screen, in metres. */
export function liveWay({ followed, shown, start, gained }: Pick<LivePose, 'followed' | 'shown' | 'start' | 'gained'>) {

    const from = followed === undefined ? undefined : start[followed]?.position;

    const to = followed === undefined ? undefined : positionIn(shown, followed);

    return from && to ? { x: to.x - from.x + gained.x, y: to.y - from.y + gained.y, z: to.z - from.z + gained.z } : gained;
}

/** The same choice as above while the poses still arrive one by one. */
export function trackLive(before: LivePose | null, frame: LiveFrame): LivePose {

    if (!before || frame.time < before.time)
        return {
            ...frame,
            start: frame.transforms,
            ways: {},
            followed: undefined,
            gained: { x: 0, y: 0, z: 0 },
            clock: frame.time,
            shown: still(frame.transforms),
            trail: [frame],
        };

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

    const next = { ...before, ...frame, ways, followed, trail: [...before.trail, frame] };

    if (followed === before.followed) return next;

    const old = liveWay(before);

    const own = liveWay({ ...next, gained: { x: 0, y: 0, z: 0 } });

    return { ...next, gained: { x: old.x - own.x, y: old.y - own.y, z: old.z - own.z } };
}

// Poses arrive unevenly. The picture follows them by about this many seconds and evens that out.
const LAG = 0.15;

/** Moves the picture on towards the newest pose, along the way the simulation took. */
export function advanceLive(live: LivePose, delta: number): LivePose {

    if (live.clock === live.time) return live;

    const gap = live.time - live.clock;

    const clock = gap < 0.001 ? live.time : live.clock + gap * (1 - Math.exp(-delta / LAG));

    const passed = live.trail.findLastIndex((frame) => frame.time <= clock);

    const trail = live.trail.slice(Math.max(0, passed));

    const [from, to] = trail;

    if (!from) return live;

    return { ...live, clock, trail, shown: to ? { from: from.transforms, to: to.transforms, fraction: (clock - from.time) / (to.time - from.time) } : still(from.transforms) };
}
