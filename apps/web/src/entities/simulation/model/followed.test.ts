import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SimulationResult } from '@repo/types';

import { followedPart, trackLive, type LivePose } from './followed.ts';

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
