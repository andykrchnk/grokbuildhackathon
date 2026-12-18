import { test } from 'node:test';
import assert from 'node:assert/strict';

import { playback, useSimulation } from './playback.ts';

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
