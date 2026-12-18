import assert from 'node:assert/strict';
import { test } from 'node:test';

import { useCameraCommand } from '../../control-camera/model/camera.ts';
import { playback, useSimulation } from '../../../entities/simulation/model/playback.ts';

import { noteEngineering, openDesignResult, resultForIteration } from './results.ts';

test('opening a result focuses the part and rewinds the current replay without replacing its frames', () => {

    const replay = { config: { timeStep: 1 / 120, steps: 1200 }, frames: [] };

    playback.load(replay);
    playback.toggle();
    playback.advance(1);

    const result = noteEngineering(
        { type: 'viewport.focus', partId: 'bob', experimentId: 'pendulum', eventId: 'focus', timestamp: new Date().toISOString() },
        resultForIteration(0),
        0,
    );

    assert.ok(result);
    openDesignResult(result.result);
    assert.equal(useSimulation.getState().result, replay);
    assert.equal(useSimulation.getState().time, 0);
    assert.equal(useSimulation.getState().playing, false);
    assert.equal(useCameraCommand.getState().target, 'bob');
});

test('iteration results use the stored index without capping it at a fixture count', () => {

    const next = noteEngineering(
        { type: 'iteration.created', iterationId: 'v7', experimentId: 'wiper', eventId: 'saved', timestamp: new Date().toISOString() },
        resultForIteration(5),
        6,
    );

    assert.equal(next?.result.title, 'Iteration 07');
    assert.equal(next?.seenIterations, 7);
});
