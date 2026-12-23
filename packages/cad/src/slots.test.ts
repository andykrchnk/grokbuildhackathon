import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSlots } from './slots.ts';

const slotsOf = (limits: Partial<Parameters<typeof createSlots>[0]> = {}) => createSlots({ places: 2, maxWaiting: 2, maxWait: 10_000, busy: () => new Error('busy'), ...limits });

test('every build at work has a place of its own, and the longest waiting is next', async () => {

    const slots = slotsOf();

    const taken = [await slots.wait(), await slots.wait()];

    assert.deepEqual(taken, [0, 1]);
    assert.equal(slots.take(), undefined);

    const order: string[] = [];

    const first = slots.wait().then((slot) => order.push('first ' + slot));

    const second = slots.wait().then((slot) => order.push('second ' + slot));

    slots.release(1);

    // The place went to the one who waited, so a warmup finds none.
    assert.equal(slots.take(), undefined);
    await first;
    slots.release(0);
    await second;
    assert.deepEqual(order, ['first 1', 'second 0']);
});

test('a full queue turns the next build away at once', async () => {

    const slots = slotsOf({ places: 1, maxWaiting: 2 });

    const giveUp = new AbortController();

    await slots.wait();

    const waiting = [slots.wait(giveUp.signal), slots.wait()];

    await assert.rejects(slots.wait(), /busy/);

    // Somebody who leaves makes room for another one.
    giveUp.abort(new Error('left'));
    await assert.rejects(waiting[0], /left/);

    const last = slots.wait();

    slots.release(0);
    assert.equal(await waiting[1], 0);
    slots.release(0);
    assert.equal(await last, 0);
});

test('waiting has an end and leaves no trace', async () => {

    const slots = slotsOf({ places: 1, maxWaiting: 1, maxWait: 20 });

    await slots.wait();
    await assert.rejects(slots.wait(), /busy/);
    slots.release(0);
    assert.equal(slots.take(), 0);
});
