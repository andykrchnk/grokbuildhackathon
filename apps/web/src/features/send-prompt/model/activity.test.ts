import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ACTIVITY_MAX, type ActivityEntry } from '@repo/types';

import { arrangeActivity, formatDuration, isWaiting, mergeActivity, secondsBetween, summarizeActivity } from './activity.ts';

function at(second: number) {

    return new Date(Date.UTC(2026, 11, 18, 12, 0, second)).toISOString();
}

function entry(id: string, second: number, rest: Partial<ActivityEntry> = {}): ActivityEntry {

    return { id, at: at(second), kind: 'thought', text: id, ...rest };
}

const ids = (entries: readonly ActivityEntry[] | undefined) => entries?.map((item) => item.id);

test('stored and live logs join without repeating an entry', () => {

    const stored = [entry('a', 1), entry('b', 2), entry('d', 4)];

    const live = [entry('b', 2), entry('c', 3), entry('e', 5)];

    assert.deepEqual(ids(mergeActivity(stored, live)), ['a', 'b', 'c', 'd', 'e']);
});

test('a step that ended on either side stays ended', () => {

    const open = entry('c1', 1, { kind: 'tool', status: 'active' });

    const done = { ...open, status: 'complete' as const, endedAt: at(9), detail: '7 parts' };

    assert.deepEqual(mergeActivity([open], [done]), [done]);
    assert.deepEqual(mergeActivity([done], [open]), [done]);
});

test('a missing side leaves the other as it is, and the length stays bounded', () => {

    const stored = [entry('a', 1)];

    assert.equal(mergeActivity(stored, undefined), stored);
    assert.equal(mergeActivity(undefined, stored), stored);
    assert.equal(mergeActivity(undefined, undefined), undefined);

    const long = Array.from({ length: ACTIVITY_MAX }, (_, index) => entry('s' + index, index));

    const merged = mergeActivity(long, [entry('last', ACTIVITY_MAX + 1)]);

    assert.equal(merged?.length, ACTIVITY_MAX);
    assert.equal(merged?.at(-1)?.id, 'last');
});

const spring = { actor: 'Spring modeler' };

const frame = { actor: 'Frame designer' };

test('everything a specialist did stands under the step that brought it in, without the notes', () => {

    const items = arrangeActivity([
        entry('plan', 1, { kind: 'stage' }),
        entry('one', 2, { kind: 'tool', tool: 'mcp__tools__delegate', status: 'complete' }),
        entry('s1', 3, { ...spring, kind: 'stage', text: 'Model the coil' }),
        entry('two', 4, { kind: 'tool', tool: 'delegate', status: 'complete' }),
        entry('f1', 5, { ...frame, kind: 'stage', text: 'Build the frame' }),
        entry('s2', 6, { ...spring, kind: 'tool', tool: 'send_message', status: 'complete' }),
        entry('s3', 7, { ...spring, kind: 'note', text: 'The coil ends at z = 42 mm' }),
        entry('s4', 8, { ...spring, kind: 'stage', text: 'Done' }),
        entry('wait', 9, { kind: 'tool', tool: 'wait_for_team', status: 'active' }),
    ]);

    assert.deepEqual(
        items.map(({ key, team }) => ({ key, team: team.map(({ name, working, entries }) => ({ name, working, entries: ids(entries) })) })),
        [
            { key: 'plan', team: [] },
            { key: 'one', team: [{ name: 'Spring modeler', working: false, entries: ['s1', 's4'] }] },
            { key: 'two', team: [{ name: 'Frame designer', working: true, entries: ['f1'] }] },
            { key: 'wait', team: [] },
        ],
    );
});

test('a message can call a specialist back to work', () => {

    const [item] = arrangeActivity([
        entry('s1', 1, { ...spring, kind: 'stage', text: 'Could not finish. Its changes that build are kept.' }),
        entry('s2', 2, { ...spring, kind: 'stage', text: 'Back to work' }),
    ]);

    assert.equal(item?.team[0]?.working, true);
});

test('a specialist whose AI stopped and was replaced goes on working', () => {

    const text = 'Claude Code stopped working: Your Claude limit is reached. Grok Build goes on with this task.';

    const [item] = arrangeActivity([entry('t1', 1, { ...frame, kind: 'stage', text: 'Build the frame' }), entry('t2', 2, { ...frame, kind: 'stage', text })]);

    assert.equal(item?.team[0]?.working, true);
});

test('the lead waits while it brings in or waits for its team', () => {

    assert.equal(isWaiting([entry('w', 1, { kind: 'tool', tool: 'wait_for_team', status: 'active' })]), true);
    assert.equal(isWaiting([entry('w', 1, { kind: 'tool', tool: 'wait_for_team', status: 'complete' })]), false);
    assert.equal(isWaiting([entry('w', 1, { ...spring, kind: 'tool', tool: 'wait_for_team', status: 'active' })]), false);
});

test('specialists without a logged start still get a group', () => {

    const [item] = arrangeActivity([entry('s1', 2, spring)]);

    assert.equal(item?.entry, undefined);
    assert.equal(item?.team[0]?.name, 'Spring modeler');
});

test('the summary counts work and specialists, not notes or how the run ended', () => {

    const entries = [
        entry('a', 1),
        entry('b', 2, { ...spring, kind: 'tool', tool: 'ask_teammate', status: 'complete' }),
        entry('c', 2, { ...spring, kind: 'note' }),
        entry('d', 3, { kind: 'tool', status: 'error' }),
        entry('end', 4, { kind: 'stage', status: 'error', text: 'Generation timed out.' }),
    ];

    assert.deepEqual(summarizeActivity(entries), { steps: 2, specialists: 1 });
});

test('durations read as words', () => {

    assert.equal(formatDuration(0.4), '0 s');
    assert.equal(formatDuration(59.7), '1 min');
    assert.equal(formatDuration(272), '4 min 32 s');
    assert.equal(formatDuration(3840), '1 h 4 min');
    assert.equal(secondsBetween(at(1), at(6)), 5);
    assert.equal(secondsBetween(at(1), undefined), undefined);
});
