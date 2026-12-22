import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Suggestion } from '@repo/types';

import { chooseSuggestions, draftWith, settledReply } from './suggestions.ts';

import type { ChatTurn } from './turns.ts';

function direction(prompt: string): Suggestion {

    return { kind: 'improve', title: prompt.slice(0, 20), prompt };
}

const reply: ChatTurn = { id: 'r1', role: 'assistant', text: 'Done.', tools: [], status: 'complete' };

test('directions belong to the last reply once its run ended', () => {

    assert.equal(settledReply([reply])?.id, 'r1');
    assert.equal(settledReply([{ ...reply, status: 'failed' }])?.id, 'r1');
    assert.equal(settledReply([{ ...reply, status: 'streaming' }]), undefined);
    assert.equal(settledReply([{ ...reply, status: undefined }]), undefined);
    assert.equal(settledReply([reply, { id: 'u2', role: 'user', text: 'Next', tools: [], status: 'complete' }]), undefined);
    assert.equal(settledReply([]), undefined);
});

test('stored directions win over asked ones, repeats drop out and four are enough', () => {

    const stored = [direction('a'), direction('a'), direction('b'), direction('c'), direction('d'), direction('e')];

    assert.deepEqual(
        chooseSuggestions(stored, [direction('x')]).map((item) => item.prompt),
        ['a', 'b', 'c', 'd'],
    );
    assert.deepEqual(
        chooseSuggestions([], [direction('x')]).map((item) => item.prompt),
        ['x'],
    );
    assert.deepEqual(chooseSuggestions(undefined, undefined), []);
});

test('choosing a direction never throws away what the user wrote', () => {

    const offered = [direction('Make it lighter.'), direction('Add a stand.')];

    assert.equal(draftWith('', 'Add a stand.', offered), 'Add a stand.');
    assert.equal(draftWith('Make it lighter. ', 'Add a stand.', offered), 'Add a stand.');
    assert.equal(draftWith('Paint it blue ', 'Add a stand.', offered), 'Paint it blue\nAdd a stand.');
});
