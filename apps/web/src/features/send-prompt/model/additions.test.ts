import assert from 'node:assert/strict';
import { test } from 'node:test';

import { interleave } from './additions.ts';

const added = (id: string, after?: number) => ({ id, at: '2026-12-22T10:00:00.000Z', text: 'Message ' + id, ...(after === undefined ? {} : { after }) });

const shape = (pieces: ReturnType<typeof interleave>) => pieces.map((piece) => (piece.kind === 'text' ? piece.text.trim() : piece.addition.id));

test('a reply without additions stays one piece, and an empty one has none', () => {

    assert.deepEqual(shape(interleave('Built it.')), ['Built it.']);
    assert.deepEqual(interleave(''), []);
});

test('messages stand where the agent read them; unread ones come last', () => {

    const text = 'Building.\n\nSteel it is.\n\nDone.';

    assert.deepEqual(shape(interleave(text, [added('waiting'), added('b', 23), added('a', 9), added('c', 23)])), ['Building.', 'a', 'Steel it is.', 'b', 'c', 'Done.', 'waiting']);
    assert.deepEqual(shape(interleave('', [added('a', 0), added('waiting')])), ['a', 'waiting']);
    // A shortened reply still shows every message.
    assert.deepEqual(shape(interleave('Short', [added('a', 500)])), ['Short', 'a']);
});
