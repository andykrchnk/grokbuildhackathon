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

    const built = advanceProgress(attempt, { ...base, type: 'agent.preview', revision: 3 });

    assert.deepEqual(built, { stage: 'Building', attempt: '2 of 3', checksReady: true, checks: 'sweep ≥ 70 deg', preview: true });

    const reviewing = advanceProgress(built, { ...base, type: 'agent.review', iterationId: 'iteration', png: 'image' });

    assert.equal(reviewing.stage, 'Reviewing');
    assert.deepEqual(reviewing.review, { requestId: 'event', iterationId: 'iteration', png: 'image', findings: '', observing: false });
});

test('targets the user changes during a run replace the ones it began with', () => {

    const before = advanceProgress({}, { ...base, type: 'agent.progress', message: 'Checks for this design · height ≤120 mm in 10 s' });

    const changed = advanceProgress(before, { ...base, type: 'agent.progress', message: 'Checks changed · height 120 → 140 mm' });

    assert.equal(changed.checks, 'height ≤120 mm in 10 s');

    const after = advanceProgress(changed, { ...base, type: 'agent.progress', message: 'Checks for this design · height ≤140 mm in 10 s' });

    assert.equal(after.checks, 'height ≤140 mm in 10 s');
});

test('motion enters the simulation stage once, even on a resumed session', () => {

    const motion = { ...base, type: 'agent.motion' as const, revision: 1, time: 0.1, transforms: {} };

    const playing = advanceProgress({}, motion);

    assert.equal(playing.stage, 'Simulating');
    assert.equal(advanceProgress(playing, { ...motion, time: 0.2 }), playing);
    assert.equal(advanceProgress(playing, { ...base, type: 'simulation.completed', iterationId: 'attempt', frameCount: 100 }).stage, 'Evaluating');
});

test('vision streams only observer findings and clears stale frames for a new attempt', () => {

    const review = { requestId: 'review', png: 'image', observing: false, findings: '' };

    const first = advanceProgress({ review }, { ...base, type: 'agent.message', message: 'Design notes' });

    assert.equal(first.review?.findings, '');

    const active = advanceProgress(first, { ...base, type: 'agent.progress', message: 'Reviewing the simulated motion…' });

    const partial = advanceProgress(active, { ...base, type: 'agent.message', message: 'The rover ' });

    const full = advanceProgress(partial, { ...base, type: 'agent.message', message: 'climbs.' });

    assert.equal(full.review?.findings, 'The rover climbs.');
    assert.equal(advanceProgress(full, { ...base, type: 'agent.progress', message: 'Attempt 2 of 3' }).review, undefined);
    assert.equal(advanceProgress(full, { ...base, type: 'agent.cancelled' }).review, undefined);
});
