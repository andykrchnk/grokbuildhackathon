import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ghostRest, noGhost, wantsCompletion } from './completion.ts';

const ghost = { draft: 'Make the spr', completion: 'ing 10 mm longer' };

test('the ghost continues exactly the draft it was asked for', () => {

    assert.equal(ghostRest(ghost, 'Make the spr'), 'ing 10 mm longer');
    assert.equal(ghostRest(noGhost, ''), '');
});

test('typing the offered characters uses the ghost up', () => {

    assert.equal(ghostRest(ghost, 'Make the spring'), ' 10 mm longer');
    assert.equal(ghostRest(ghost, 'Make the spring 10 mm longer'), '');
});

test('anything else drops it', () => {

    assert.equal(ghostRest(ghost, 'Make the spro'), '');
    assert.equal(ghostRest(ghost, 'Make the sp'), '');
    assert.equal(ghostRest(ghost, ''), '');
    assert.equal(ghostRest({ ...ghost, completion: '' }, ghost.draft), '');
});

test('short, blank and very long drafts are left alone', () => {

    assert.equal(wantsCompletion('Mo'), false);
    assert.equal(wantsCompletion('     '), false);
    assert.equal(wantsCompletion('Mov'), true);
    assert.equal(wantsCompletion('x'.repeat(2001)), false);
});
