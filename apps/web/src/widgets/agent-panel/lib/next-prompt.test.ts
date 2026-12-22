import { test } from 'node:test';
import assert from 'node:assert/strict';

import { withoutNextPrompt } from './next-prompt.ts';

test('drops the trailing follow-up line of an old reply', () => {

    assert.equal(withoutNextPrompt('Hi! I can help you design a mechanism.\n\nNext prompt: Design a four-bar windshield wiper'), 'Hi! I can help you design a mechanism.');
    assert.equal(withoutNextPrompt('Done.\n**Next prompt:** "Make the crank 10 mm longer"'), 'Done.');
});

test('leaves replies without a follow-up untouched', () => {

    assert.equal(withoutNextPrompt('Plain answer.'), 'Plain answer.');
});
