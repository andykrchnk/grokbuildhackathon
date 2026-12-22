import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mentionFinder } from './mentions.ts';

const find = mentionFinder([
    { id: 'base-plate', name: 'Base plate' },
    { id: 'leg-1', name: 'Left leg' },
    { id: 'leg-10', name: 'Right leg' },
    { id: 'pinion', name: 'Pinion' },
]);

const links = (text: string) => find(text).flatMap((segment) => (typeof segment === 'string' ? [] : [segment.id]));

test('finds IDs and names and keeps the text whole', () => {

    const text = 'Move base-plate 2 mm down, then check the left leg.';

    assert.deepEqual(links(text), ['base-plate', 'leg-1']);
    assert.equal(
        find(text)
            .map((segment) => (typeof segment === 'string' ? segment : segment.text))
            .join(''),
        text,
    );
});

test('never links a part inside a longer ID or word', () => {

    assert.deepEqual(links('leg-10 and leg-1, not leg-100 or opinion'), ['leg-10', 'leg-1']);
});

test('one-word names must match exactly', () => {

    assert.deepEqual(links('Pinion, pinion, PINION'), ['pinion', 'pinion']);
});

test('works without a model and with characters that mean something in a pattern', () => {

    assert.deepEqual(mentionFinder([])('Any text'), ['Any text']);
    assert.deepEqual(
        mentionFinder([{ id: 'a', name: 'Plate (top)' }])('The plate (top).').filter((segment) => typeof segment !== 'string'),
        [{ text: 'plate (top)', id: 'a' }],
    );
});
