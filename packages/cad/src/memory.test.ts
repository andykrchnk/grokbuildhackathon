import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';

import { memoryOfServer } from './memory.ts';
import { compilersWith } from './runtime.ts';

test('the limit of a container counts, and without one the memory of the computer', () => {

    const folder = mkdtempSync(join(tmpdir(), 'memory-test-'));

    const file = (name: string, text: string) => {

        writeFileSync(join(folder, name), text);

        return join(folder, name);
    };

    try {

        const none = join(folder, 'missing');

        const all = memoryOfServer([none]);

        assert.ok(all > 0 && all <= totalmem());
        assert.equal(memoryOfServer([none, file('limited', '536870912\n')]), 536870912);

        // How Linux says that there is no limit, in the two places where it can be.
        assert.equal(memoryOfServer([file('new', 'max\n'), file('old', '9223372036854771712\n')]), all);
    } finally {

        rmSync(folder, { recursive: true, force: true });
    }
});

test('a small server builds two designs at once, and a larger one four', () => {

    assert.deepEqual([512, 1024, 2048].map((megabytes) => compilersWith(megabytes * 1024 ** 2)), [2, 2, 2]); // prettier-ignore
    assert.deepEqual(
        [3, 4, 64].map((gigabytes) => compilersWith(gigabytes * 1024 ** 3)),
        [4, 4, 4],
    );
});
