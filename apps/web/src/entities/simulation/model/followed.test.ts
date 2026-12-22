import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SimulationResult } from '@repo/types';

import { advanceLive, followedPart, liveWay, trackLive, type LivePose } from './followed.ts';

const rotation = { x: 0, y: 0, z: 0, w: 1 };

/** Records where each part is, one function of time per part. */
function record(parts: Record<string, (t: number) => { x: number; z: number }>, trackPartId?: string): SimulationResult {

    return {
        config: { timeStep: 0.01, steps: 300, trackPartId },
        frames: Array.from({ length: 301 }, (_, step) => ({
            step,
            transforms: Object.fromEntries(Object.entries(parts).map(([id, at]) => [id, { position: { y: 0, ...at(step * 0.01) }, rotation }])),
            measurements: [],
        })),
    };
}

test('the camera follows the body of a vehicle, whatever it is called', () => {

    // The wheel turns around a point away from its own origin.
    const rover = { wheel: (t: number) => ({ x: t + 0.2 * Math.sin(9 * t), z: 0.1 * Math.cos(9 * t) }), body: (t: number) => ({ x: t, z: 0 }) };

    assert.equal(followedPart(record(rover)), 'body');
    assert.equal(followedPart(record(rover, 'wheel')), 'body');
});

test('the camera stays with the part that stands still', () => {

    const crane = { hook: (t: number) => ({ x: Math.cos(t), z: Math.sin(t) }), base: () => ({ x: 0.4, z: 0 }) };

    assert.equal(followedPart(record(crane)), 'base');
});

/** Plays a recording as the agent's simulation sends it, pose by pose. */
function stream({ config, frames }: SimulationResult) {

    return frames.reduce<LivePose[]>((poses, { step, transforms }) => [...poses, trackLive(poses.at(-1) ?? null, { time: step * config.timeStep, transforms })], []);
}

test('the camera follows a vehicle while the agent still simulates it', () => {

    const rover = {
        wheel: (t: number) => ({ x: t + 0.2 * Math.sin(9 * t), z: 0.1 * Math.cos(9 * t) }),
        body: (t: number) => ({ x: t, z: 0 }),
        deck: (t: number) => ({ x: t, z: 0.001 * t }),
    };

    const poses = stream(record(rover));

    const last = poses.at(-1)!;

    assert.equal(last.followed, 'body');
    assert.equal(last.transforms.body!.position.x - last.start.body!.position.x, 3);
    // Once the ways differ, it stays with one part.
    assert.equal(new Set(poses.slice(20).map(({ followed }) => followed)).size, 1);
});

test('a machine that stands keeps the camera home, and a new simulation starts over', () => {

    const crane = { hook: (t: number) => ({ x: Math.cos(t), z: Math.sin(t) }), base: () => ({ x: 0.4, z: 0 }) };

    const last = stream(record(crane)).at(-1)!;

    assert.equal(last.followed, 'base');

    const again = trackLive(last, { time: 0, transforms: last.transforms });

    assert.equal(again.start, last.transforms);
    assert.equal(again.followed, undefined);
});

test('poses that arrive in bursts are drawn as one even motion', () => {

    const car = { body: (t: number) => ({ x: t, z: 0 }) };

    const { frames } = record(car);

    let live: LivePose | null = null;

    let sent = 0;

    const steps: number[] = [];

    // Sixty pictures a second, while the network delivers ten poses with every sixth of them.
    for (let picture = 0; picture < 150; picture++) {

        for (let i = 0; picture % 6 === 0 && i < 10 && sent < frames.length; i++, sent++) live = trackLive(live, { time: sent * 0.01, transforms: frames[sent]!.transforms });

        const before = liveWay(live!).x;

        live = advanceLive(live!, 1 / 60);
        steps.push(liveWay(live).x - before);
    }

    const even = steps.slice(60, 140);

    assert.ok(Math.min(...even) > 0.005 && Math.max(...even) < 0.035, 'each picture moves a little, never a whole burst: ' + Math.max(...even));
    assert.ok(live!.trail.length <= 40, 'poses already drawn are let go');
});

test('the picture ends exactly on the last pose', () => {

    const car = { body: (t: number) => ({ x: t, z: 0 }) };

    let live = stream(record(car)).at(-1)!;

    for (let i = 0; i < 200; i++) live = advanceLive(live, 1 / 60);

    assert.equal(liveWay(live).x, 3);
    assert.equal(live.trail.length, 1);
    assert.equal(advanceLive(live, 1 / 60), live);
});

test('changing to another part does not move the camera', () => {

    // The wheel starts slower than the body and is followed first.
    const rover = { wheel: (t: number) => ({ x: t < 0.5 ? 0.5 * t : 0.25 + 3 * (t - 0.5), z: 0 }), body: (t: number) => ({ x: t, z: 0 }) };

    let live: LivePose | null = null;

    let changes = 0;

    for (const { step, transforms } of record(rover).frames) {

        const before: LivePose | null = live;

        live = trackLive(live, { time: step * 0.01, transforms });

        if (before?.followed && live.followed !== before.followed) {

            changes++;
            assert.ok(Math.abs(liveWay(live).x - liveWay(before).x) < 1e-9);
        }

        live = advanceLive(live, 1 / 60);
    }

    assert.equal(changes, 1);
});
