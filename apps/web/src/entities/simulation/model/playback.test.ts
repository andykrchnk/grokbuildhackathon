import { test } from 'node:test';
import assert from 'node:assert/strict';

import { currentPose, playback, useSimulation } from './playback.ts';

test('playback respects speed, stops at the end and restarts on replay', () => {

    const duration = 10;

    playback.load({ config: { steps: 1200, timeStep: 1 / 120 }, frames: [] });
    playback.changeSpeed(2);
    playback.toggle();
    playback.advance(0.5);
    assert.equal(useSimulation.getState().time, 1);
    playback.seek(duration - 0.1);
    playback.advance(1);
    assert.equal(useSimulation.getState().time, duration);
    assert.equal(useSimulation.getState().playing, false);
    playback.toggle();
    assert.equal(useSimulation.getState().time, 0);
    playback.load(null);
    playback.toggle();
    assert.equal(useSimulation.getState().time, 0);
    assert.equal(useSimulation.getState().playing, false);
});

test('inspection pauses playback at the check and clamps to the recorded duration', () => {

    playback.load({ config: { steps: 120, timeStep: 1 / 60 }, frames: [] });
    playback.toggle();
    playback.inspect(1.25);
    playback.advance(0.5);
    assert.equal(useSimulation.getState().time, 1.25);
    assert.equal(useSimulation.getState().playing, false);
    playback.inspect(3);
    assert.equal(useSimulation.getState().time, 2);
    playback.load(null);
});

test('the pose on screen lies between two recorded ones, and a running simulation comes first', () => {

    const at = (x: number) => ({ body: { position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } });

    const frames = [0, 1, 2].map((step) => ({ step, transforms: at(step), measurements: [] }));

    playback.load({ config: { steps: 2, timeStep: 0.5 }, frames });
    playback.seek(0.75);
    assert.deepEqual(currentPose(), { from: at(1), to: at(2), fraction: 0.5 });
    playback.seek(1);
    assert.deepEqual(currentPose(), { from: at(2), to: at(2), fraction: 0 });

    playback.live({ time: 0, transforms: at(7) });
    assert.deepEqual(currentPose()?.from, at(7));
    playback.live(null);
    playback.load(null);
    assert.equal(currentPose(), undefined);
});
