import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { watchEvents } from './agent.ts';

/** Stands in for the browser's connection to the live events. */
function openEvents(t: TestContext) {

    const source = Object.assign(new EventTarget(), { address: '', close: t.mock.fn() });

    const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');

    Object.defineProperty(globalThis, 'EventSource', {
        configurable: true,
        value: function (address: string) {

            return Object.assign(source, { address });
        },
    });
    t.after(() => {

        if (original) Object.defineProperty(globalThis, 'EventSource', original);
        else Reflect.deleteProperty(globalThis, 'EventSource');
    });

    return source;
}

test('subscribes to the events of one run and closes on abort', async (t) => {

    const source = openEvents(t);

    const ctrl = new AbortController();

    const onLost = t.mock.fn();

    const connected = watchEvents('exp', { onEvent: t.mock.fn(), onLost }, ctrl.signal, 'run');

    assert.deepEqual(JSON.parse(decodeURIComponent(source.address.split('?input=')[1])), { experimentId: 'exp', sessionId: 'run' });
    source.dispatchEvent(new Event('connected'));
    await connected;
    ctrl.abort();
    assert.equal(source.close.mock.callCount(), 1);
    assert.equal(onLost.mock.callCount(), 0);
});

test('a connection that fails before it opens is closed and reported once', async (t) => {

    const source = openEvents(t);

    const onLost = t.mock.fn();

    const connected = watchEvents('exp', { onEvent: t.mock.fn(), onLost }, new AbortController().signal);

    source.dispatchEvent(new Event('serialized-error'));
    await assert.rejects(connected, /Lost the live connection/);
    assert.equal(source.close.mock.callCount(), 1);
    assert.equal(onLost.mock.callCount(), 0);
});
