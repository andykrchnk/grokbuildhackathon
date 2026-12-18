import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBlocks } from './markdown.ts';

test('markdown keeps paragraphs and fenced code', () => {

    const blocks = parseBlocks('Raise the ratio.\n\n```ts\nexport const ratio = 2\n```\n');

    assert.deepEqual(blocks, [
        { type: 'paragraph', text: 'Raise the ratio.' },
        { type: 'code', language: 'ts', code: 'export const ratio = 2' },
    ]);
});

test('an open fence still renders while the reply streams', () => {

    const blocks = parseBlocks('```bash\nnode design.js');

    assert.deepEqual(blocks, [{ type: 'code', language: 'bash', code: 'node design.js' }]);
});
