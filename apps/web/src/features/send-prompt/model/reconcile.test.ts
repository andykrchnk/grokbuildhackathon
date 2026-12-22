import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ExperimentEvent } from '@repo/types';

import { createRun, rebase, receive, replyText, replyTools, startSession, type RunState } from './reconcile.ts';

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

test('the log follows the shared rules and a repeated event changes nothing', () => {

    const run = createRun({ designId: 'design-1', ...base, activity: [{ id: 'e1', at: at(1), kind: 'thought', text: 'Planning the coil' }] });

    const thought: ExperimentEvent = { ...base, eventId: 'e1', timestamp: at(1), type: 'agent.progress', kind: 'thought', message: 'Planning the coil' };

    const status: ExperimentEvent = { ...base, eventId: 'e2', timestamp: at(2), type: 'agent.progress', kind: 'status', message: 'Thinking' };

    const started: ExperimentEvent = { ...base, eventId: 'e3', timestamp: at(3), type: 'agent.tool.started', callId: 'c1', tool: 'check_design', label: 'Building the model' };

    const done: ExperimentEvent = { ...base, eventId: 'e4', timestamp: at(5), type: 'agent.tool.completed', callId: 'c1', tool: 'check_design', success: true, detail: '7 parts' };

    const { run: next } = feed(run, [thought, status, started, started, done]);

    assert.deepEqual(next.activity, [
        { id: 'e1', at: at(1), kind: 'thought', text: 'Planning the coil' },
        { id: 'c1', at: at(3), kind: 'tool', tool: 'check_design', text: 'Building the model', status: 'complete', endedAt: at(5), detail: '7 parts' },
    ]);
});

test('what specialists do is logged but stays out of the reply', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const started: ExperimentEvent = { ...base, eventId: 'e2', timestamp: at(2), type: 'agent.tool.started', callId: 'c1', tool: 'apply_edits', actor: 'Spring modeler' };

    const { run: next } = feed(run, [text('e1', 1, 'One '), started, text('e3', 3, 'sentence.')]);

    assert.equal(replyText(next), 'One sentence.');
    assert.deepEqual(replyTools(next), []);
    assert.equal(next.activity[0]?.actor, 'Spring modeler');
});

test('a run that failed or was stopped can still leave a model', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const failed: ExperimentEvent = { ...base, eventId: 'e1', timestamp: at(1), type: 'agent.failed', reason: 'Timed out' };

    const stopped: ExperimentEvent = { ...base, eventId: 'e2', timestamp: at(1), type: 'agent.cancelled', preview: true };

    assert.equal(feed(run, [failed]).run.built, false);
    assert.equal(feed(run, [{ ...failed, preview: true }]).run.built, true);
    assert.equal(feed(run, [stopped]).run.built, true);
});

test('a dropped stream continues from the stored reply without repeating text', () => {

    const { run } = feed(createRun({ designId: 'design-1', ...base }), [text('e1', 1, 'First'), text('e2', 2, ' second'), text('e3', 6, ' later')]);

    const next = rebase(run, { content: 'First second and missed', updatedAt: at(5), activity: [{ id: 'a', at: at(3), kind: 'thought', text: 'Missed' }] });

    assert.equal(replyText(next), 'First second and missed later');
    assert.equal(next.activity.length, 1);
    assert.equal(replyText(feed(next, [text('e4', 7, '!')]).run), 'First second and missed later!');
});

test('the team follows the server and nobody stays at work after the run', () => {

    const run = createRun({ designId: 'design-1', ...base });

    const lead = { name: 'Lead', role: 'lead' as const, task: 'Desk lamp', status: 'working' as const, parts: [], focus: [], doing: 'Reviewing' };

    const { run: live } = feed(run, [{ ...base, eventId: 'e1', timestamp: at(1), type: 'agent.team', members: [lead] }]);

    assert.deepEqual(live.team, [lead]);

    const { run: ended } = feed(live, [{ ...base, eventId: 'e2', timestamp: at(2), type: 'agent.cancelled' }]);

    assert.equal(ended.team[0]?.status, 'stopped');
    assert.equal(ended.team[0]?.doing, undefined);
});

test('what the user adds is placed where it was read and separates the answer to it', () => {

    const added: ExperimentEvent = { ...base, eventId: 'a1', timestamp: at(2), type: 'agent.addition', additionId: 'wish', text: 'Use steel' };

    const { run } = feed(createRun({ designId: 'design-1', ...base }), [text('e1', 1, 'Building. '), added]);

    assert.deepEqual(run.additions, [{ id: 'wish', at: at(2), text: 'Use steel' }]);

    const read: ExperimentEvent = { ...base, eventId: 'a2', timestamp: at(3), type: 'agent.addition.read', additionIds: ['wish'] };

    const { run: next } = feed(run, [read, text('e2', 4, 'Steel it is.')]);

    assert.deepEqual(next.additions, [{ id: 'wish', at: at(2), text: 'Use steel', after: 9 }]);
    assert.equal(replyText(next), 'Building.\n\nSteel it is.');

    // After a dropped stream the stored reply says what was read; a message newer than it stays.
    const later: ExperimentEvent = { ...added, eventId: 'a3', additionId: 'later', timestamp: at(9), text: 'Add a handle' };

    const resumed = rebase(feed(run, [later]).run, { content: 'Building.', updatedAt: at(8), additions: next.additions });

    assert.deepEqual(resumed.additions, [...next.additions, { id: 'later', at: at(9), text: 'Add a handle' }]);
});
