import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ExperimentEvent } from '@repo/types';

import { createRun, receive, replyText, replyTools, startSession, type RunState } from './reconcile.ts';

const base = { experimentId: 'exp-1', sessionId: 'ses-1' };

function at(second: number) {

    return new Date(Date.UTC(2026, 11, 18, 12, 0, second)).toISOString();
}

function text(eventId: string, second: number, message: string, sessionId = 'ses-1'): ExperimentEvent {

    return { ...base, sessionId, eventId, timestamp: at(second), type: 'agent.message', message };
}

function feed(run: RunState, events: ExperimentEvent[], open = 'design-1') {

    let next = run;

    const accepted: string[] = [];

    for (const event of events) {

        const result = receive(next, event, open);

        next = result.run;
        accepted.push(...result.accepted.map((item) => item.eventId));
    }

    return { run: next, accepted };
}

test('duplicate events are applied once', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const { run: next, accepted } = feed(run, [text('e1', 1, 'Hello'), text('e1', 1, 'Hello'), text('e2', 2, ' there'), text('e2', 2, ' there')]);

    assert.equal(replyText(next), 'Hello there');
    assert.deepEqual(accepted, ['e1', 'e2']);
});

test('out-of-order deltas and tools land in timestamp order', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const done: ExperimentEvent = { ...base, eventId: 'e3', timestamp: at(3), type: 'agent.tool.completed', callId: 'c1', tool: 'Edit', success: true };

    const started: ExperimentEvent = { ...base, eventId: 'e2', timestamp: at(2), type: 'agent.tool.started', callId: 'c1', tool: 'Edit' };

    const { run: next } = feed(run, [text('e4', 4, 'Done.'), done, text('e1', 1, 'Editing.'), started]);

    assert.equal(replyText(next), 'Editing.\n\nDone.');
    assert.deepEqual(replyTools(next), [{ callId: 'c1', tool: 'Edit', status: 'complete' }]);
});

test('events for another design, experiment or session are ignored', () => {

    const run = createRun({ designId: 'design-1', ...base });

    assert.deepEqual(feed(run, [text('e1', 1, 'late')], 'design-2').accepted, []);
    assert.deepEqual(feed(run, [{ ...text('e2', 1, 'other'), experimentId: 'exp-2' }]).accepted, []);
    assert.deepEqual(feed(run, [text('e3', 1, 'old run', 'ses-0')]).accepted, []);
    assert.equal(replyText(feed(run, [text('e1', 1, 'late')], 'design-2').run), '');
});

test('events before the session is known are buffered, then released once', () => {

    const run = createRun({ designId: 'design-1', experimentId: 'exp-1' });

    const early = feed(run, [text('e1', 1, 'Fast'), text('e1', 1, 'Fast'), text('e0', 0, 'stale', 'ses-0')]);

    assert.deepEqual(early.accepted, []);

    const started = startSession(early.run, base, 'design-1');

    assert.deepEqual(
        started.accepted.map((event) => event.eventId),
        ['e1'],
    );
    assert.equal(replyText(started.run), 'Fast');
    assert.deepEqual(feed(started.run, [text('e1', 1, 'Fast')]).accepted, []);
});

test('a resumed run keeps the stored text and skips deltas already in it', () => {

    const run = createRun({ designId: 'design-1', ...base, base: 'Saved part', since: at(5) });

    const { run: next } = feed(run, [text('e1', 4, 'Saved part'), text('e2', 6, ' and more')]);

    assert.equal(replyText(next), 'Saved part and more');
});

test('terminal events settle the run', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const failed = feed(run, [{ ...base, eventId: 'e1', timestamp: at(1), type: 'agent.failed', reason: 'Timed out' }]).run;

    assert.equal(failed.status, 'failed');
    assert.equal(failed.reason, 'Timed out');

    const built = feed(run, [{ ...base, eventId: 'e2', timestamp: at(1), type: 'agent.completed', preview: true }]).run;

    assert.equal(built.status, 'completed');
    assert.equal(built.built, true);
});
