import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sentenceOf } from '../../../shared/api/refusal.ts';

const sentence = 'You used your 30 runs of today. Try again tomorrow.';

test('a refusal is told in the words of the server, and never as a list of schema issues', async () => {

    assert.equal(await sentenceOf(Response.json({ error: { message: sentence, code: -32029 } })), sentence);
    assert.equal(await sentenceOf(Response.json({ error: sentence })), sentence);

    for (const response of [Response.json({ error: { message: '[{"code":"custom"}]' } }), Response.json({ error: 'x'.repeat(301) }), Response.json({}), new Response('<html>')])
        assert.equal(await sentenceOf(response), undefined);
});
