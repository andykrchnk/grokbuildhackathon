import assert from 'node:assert/strict';
import { test } from 'node:test';

import { at, clamp, glide, part, settle, SWING_RATE, swingOf, typed } from './timeline.ts';

test('easings start at 0, end at 1 and never leave that range', () => {

    for (const ease of [settle, glide]) {

        assert.equal(ease(0), 0);
        assert.equal(ease(1), 1);

        for (let x = 0; x <= 1; x += 0.05) assert.equal(ease(x), clamp(ease(x)));
    }
});

test('a stretch of time is 0 before it and 1 after it', () => {

    assert.equal(part(1, 2, 4), 0);
    assert.equal(part(4, 2, 4), 0.5);
    assert.equal(part(9, 2, 4), 1);
});

test('keys hold their first and last value and pass through every one between', () => {

    const keys = [
        [1, 5],
        [2, -3],
        [4, 0],
    ] as const;

    assert.equal(at(keys, 0), 5);
    assert.equal(at(keys, 2), -3);
    assert.equal(at(keys, 3), -1.5);
    assert.equal(at(keys, 9), 0);
});

test('a load hangs still under a still arm, swings when the arm turns and comes to rest', () => {

    const options = { period: 1.5, damping: 1.2, reach: 0.6 };

    assert.ok(swingOf(() => 0.4, 2, options).back.every((angle) => Math.abs(angle) < 1e-6));

    const { out, back } = swingOf((time) => glide(clamp(time / 2)), 12, options);

    const during = Math.max(...back.subarray(0, 2 * SWING_RATE).map(Math.abs));

    assert.ok(during > 0.02 && during < 1);
    // Thrown outwards, never towards the tower while the arm turns at speed.
    assert.ok(Math.max(...out) > 0.02);
    assert.ok(Math.abs(back[back.length - 1]) < during / 100);
});

test('a request appears letter by letter and then stays', () => {

    assert.equal(typed('crane', 0, 2), '');
    assert.equal(typed('crane', 0.8, 2), 'cr');
    assert.equal(typed('crane', 30, 2), 'crane');
});
