import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkDesignName, DESIGN_NAME_MAX } from './name.ts';
import { formatRelative } from './time.ts';

test('a blank or whitespace-only design name is rejected before any request', () => {

    for (const name of ['', '   ', '\n\t']) {

        const check = checkDesignName(name);

        assert.equal(check.ok, false);
        assert.ok(!check.ok && check.message.length > 0);
    }
});

test('a design name is trimmed and capped at the shared maximum', () => {

    assert.deepEqual(checkDesignName('  Worm gear drive  '), { ok: true, name: 'Worm gear drive' });
    assert.equal(checkDesignName('x'.repeat(DESIGN_NAME_MAX)).ok, true);
    assert.equal(checkDesignName('x'.repeat(DESIGN_NAME_MAX + 1)).ok, false);
});

test('relative times accept server ISO timestamps', () => {

    const now = Date.parse('2026-12-18T12:00:00.000Z');

    assert.equal(formatRelative('2026-12-18T11:59:50.000Z', now), 'Just now');
    assert.equal(formatRelative('2026-12-18T11:48:00.000Z', now), '12 min ago');
    assert.equal(formatRelative(now - 3 * 3600000, now), '3 h ago');
});
