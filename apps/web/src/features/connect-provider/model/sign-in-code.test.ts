import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSignInCode } from './sign-in-code.ts';

test('a pasted code comes without the space around it', () => {

    assert.deepEqual(readSignInCode('  one-time-code#state \n'), { code: 'one-time-code#state' });
});

test('what cannot be a code does not leave the page, because the tool takes only one try', () => {

    assert.match((readSignInCode('  ') as { message: string }).message, /Paste the code/);

    for (const text of ['abc', 'one-time code', 'https://auth.test/ď'.repeat(2), 'x'.repeat(4001)])
        assert.match((readSignInCode(text) as { message: string }).message, /not the whole code/, text.slice(0, 20));
});
