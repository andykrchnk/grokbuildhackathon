import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatMessageZod, type ChatMessage } from '@repo/types';

import { liveTail, mergeTurns, toTurns } from './messages.ts';

const at = '2026-12-18T12:00:00.000Z';

function message(input: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'seq'>): ChatMessage {

    return ChatMessageZod.parse({ designId: 'design-1', content: '', status: 'complete', createdAt: at, updatedAt: at, ...input });
}

test('stored messages map to turns in seq order with tools and a result card', () => {

    const turns = toTurns([
        message({
            id: 'm2',
            role: 'assistant',
            seq: 2,
            content: 'Cut six holes.',
            iterationIndex: 2,
            tools: [{ callId: 'c1', tool: 'Edit', status: 'complete', files: ['design/assembly.py'] }],
        }),
        message({ id: 'm1', role: 'user', seq: 1, content: 'Lighten the pinion' }),
        message({ id: 'm1', role: 'user', seq: 1, content: 'Lighten the pinion' }),
    ]);

    assert.deepEqual(
        turns.map((turn) => [turn.id, turn.role, turn.text]),
        [
            ['m1', 'user', 'Lighten the pinion'],
            ['m2', 'assistant', 'Cut six holes.'],
        ],
    );
    assert.deepEqual(turns[1]?.tools, [{ callId: 'c1', tool: 'Edit', status: 'complete', files: ['design/assembly.py'] }]);
    assert.equal(turns[1]?.result?.iterationIndex, 2);
    assert.equal(turns[1]?.result?.source, 'live');
    assert.equal(turns[0]?.result, undefined);
});

test('a message without an iteration has no result card', () => {

    const [turn] = toTurns([message({ id: 'm1', role: 'assistant', seq: 0, content: 'Explained the pair.' })]);

    assert.equal(turn?.result, undefined);
    assert.deepEqual(turn?.tools, []);
});

test('only a pending or streaming assistant message at the end is a live run', () => {

    const user = message({ id: 'u', role: 'user', seq: 1 });

    assert.equal(liveTail([user, message({ id: 'a', role: 'assistant', seq: 2, status: 'streaming', sessionId: 's1' })])?.id, 'a');
    assert.equal(liveTail([user, message({ id: 'a', role: 'assistant', seq: 2, status: 'failed' })]), undefined);
    assert.equal(liveTail([message({ id: 'a', role: 'assistant', seq: 0, status: 'pending' }), message({ id: 'u', role: 'user', seq: 1 })]), undefined);
});

test('a re-read keeps details only the live stream saw', () => {

    const server = toTurns([message({ id: 'a', role: 'assistant', seq: 1, content: 'Done', tools: [{ callId: 'c1', tool: 'Bash', status: 'complete' }] })]);

    const local = [{ id: 'a', role: 'assistant' as const, text: 'Do', tools: [{ callId: 'c1', tool: 'Bash', status: 'active' as const, arguments: '{}' }] }];

    const [merged] = mergeTurns(server, local);

    assert.equal(merged?.text, 'Done');
    assert.deepEqual(merged?.tools, [{ callId: 'c1', tool: 'Bash', status: 'complete', arguments: '{}' }]);
});

test('what the user added during a run is kept with its reply, and the stored version wins', () => {

    const additions = [{ id: 'wish', at, text: 'Use steel', after: 9 }];

    const [turn] = toTurns([message({ id: 'm1', role: 'assistant', seq: 0, content: 'Building.', additions })]);

    assert.deepEqual(turn?.additions, additions);

    const [stored] = toTurns([message({ id: 'm1', role: 'assistant', seq: 0, content: 'Building.' })]);

    assert.equal(mergeTurns([stored!], [turn!])[0]?.additions, undefined);
    assert.deepEqual(mergeTurns([turn!], [{ ...turn!, additions: [] }])[0]?.additions, additions);
});
