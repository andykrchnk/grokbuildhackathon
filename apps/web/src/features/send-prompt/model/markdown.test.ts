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

test('a table keeps its cells, also right under a sentence and with an escaped bar', () => {

    const blocks = parseBlocks('Measured:\n| Check | Result |\n|---|:-:|\n| Drift | about 0.2 mm |\n| `a \\| b` | none | extra |\n| Short |\n\nDone.');

    assert.deepEqual(blocks, [
        { type: 'paragraph', text: 'Measured:' },
        {
            type: 'table',
            head: ['Check', 'Result'],
            rows: [
                ['Drift', 'about 0.2 mm'],
                ['`a | b`', 'none'],
                ['Short', ''],
            ],
        },
        { type: 'paragraph', text: 'Done.' },
    ]);
});

test('a sentence with a bar is no table, and half a table does not break the reply while it streams', () => {

    assert.deepEqual(parseBlocks('Use a | b here\nand go on'), [{ type: 'paragraph', text: 'Use a | b here and go on' }]);
    assert.deepEqual(parseBlocks('| Check | Result |'), [{ type: 'paragraph', text: '| Check | Result |' }]);
    assert.deepEqual(parseBlocks('| Check | Result |\n|---|---|'), [{ type: 'table', head: ['Check', 'Result'], rows: [] }]);
});
