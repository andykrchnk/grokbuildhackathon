import assert from 'node:assert/strict';
import { test } from 'node:test';

import { useCameraCommand } from '../../control-camera/model/camera.ts';
import { playback, useSimulation } from '../../../entities/simulation/model/playback.ts';
import { useAssembly } from '../../../entities/assembly/model/drive.ts';

import { applyViewport, noteEngineering, resultForIteration, rewindTo } from './results.ts';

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
    rewindTo(result.result);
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

test('the agent plays simulated motion live and points the viewport at parts', () => {

    const base = { experimentId: 'lift', eventId: crypto.randomUUID(), timestamp: new Date().toISOString() };

    const agent = { ...base, sessionId: 'session' };

    const pose = { position: { x: 0, y: 0.1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    applyViewport({ ...agent, type: 'agent.motion', revision: 2, time: 0.5, transforms: { wheel: pose } });

    const { live } = useSimulation.getState();

    assert.equal(live?.time, 0.5);
    assert.deepEqual(live.transforms, { wheel: pose });

    applyViewport({ ...base, type: 'viewport.focus', partId: 'wheel' });
    assert.equal(useAssembly.getState().selected, 'wheel');
    assert.equal(useCameraCommand.getState().target, 'wheel');

    applyViewport({ ...base, type: 'viewport.highlight', partIds: [] });
    assert.equal(useAssembly.getState().selected, null);
    assert.equal(useCameraCommand.getState().target, null);

    // A new draft or the end of the run returns the model to its resting pose.
    applyViewport({ ...agent, type: 'agent.completed' });
    assert.equal(useSimulation.getState().live, null);
});
