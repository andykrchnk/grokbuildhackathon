import { test } from 'node:test';
import assert from 'node:assert/strict';

import { advanceProgress } from './progress.ts';

const base = { eventId: 'event', timestamp: new Date().toISOString(), sessionId: 'session', experimentId: 'experiment' };

test('requirements become visible before geometry, and revised attempts retain their progress', () => {

    const planning = advanceProgress({}, { ...base, type: 'agent.progress', message: 'Generating independent tests…' });

    assert.equal(planning.stage, 'Planning tests');

    const frozen = advanceProgress(planning, { ...base, type: 'agent.progress', message: 'Frozen checks · sweep ≥ 70 deg' });

    assert.equal(frozen.checksReady, true);
    assert.equal(frozen.preview, undefined);

    const attempt = advanceProgress(frozen, { ...base, type: 'agent.progress', message: 'Attempt 2 of 3 · sweep ≥ 70 deg' });

    assert.equal(attempt.stage, 'Revising');

    const reviewing = advanceProgress(attempt, { ...base, type: 'agent.preview', revision: 3, requestId: 'request' });

    assert.deepEqual(reviewing, { stage: 'Reviewing', attempt: '2 of 3', checksReady: true, preview: true });
});

test('motion enters the simulation stage once, even on a resumed session', () => {

    const motion = { ...base, type: 'agent.motion' as const, revision: 1, time: 0.1, transforms: {} };

    const playing = advanceProgress({}, motion);

    assert.equal(playing.stage, 'Simulating');
    assert.equal(advanceProgress(playing, { ...motion, time: 0.2 }), playing);
    assert.equal(advanceProgress(playing, { ...base, type: 'simulation.completed', iterationId: 'attempt', frameCount: 100 }).stage, 'Evaluating');
});
