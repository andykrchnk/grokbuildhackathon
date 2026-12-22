import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mergeChanges } from './changes.ts';

test('edits made while one is saving go out together', () => {

    assert.deepEqual(mergeChanges(null, { finish: 'matte' }), { finish: 'matte' });
    assert.deepEqual(mergeChanges({ finish: 'matte' }, { color: '#ff0000' }), { finish: 'matte', color: '#ff0000' });
    assert.deepEqual(mergeChanges({ material: 'steel', color: '#ff0000' }, { color: null }), { material: 'steel', color: null });
});

test('a new material drops the look chosen for the old one', () => {

    assert.deepEqual(mergeChanges({ finish: 'matte', color: '#ff0000' }, { material: 'brass' }), { material: 'brass' });
});
