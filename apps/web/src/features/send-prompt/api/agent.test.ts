import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { createExperiment, stream, watchEvents } from './agent.ts';

test('a blank workspace starts with the first prompt and no preset performance targets', async (t) => {

    const requirements = 'Build a rowing machine';

    const input = { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] };

    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {

        assert.equal(url, '/trpc/experiment.create');
        assert.deepEqual(JSON.parse(String(init.body)), input);

        return Response.json({ result: { data: { id: 'rower', ...input } } });
    });

    assert.equal(await createExperiment(requirements), 'rower');
});

function openStream(t: TestContext) {

    const events = new EventTarget();

    const response = Promise.withResolvers<Response>();

    const fetch = t.mock.method(globalThis, 'fetch', () => response.promise);

    const close = t.mock.fn();

    const source = Object.assign(events, {
        close,
        onmessage: (event: MessageEvent<string>) => {

            void event;
        },
    });

    const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');

    Object.defineProperty(globalThis, 'EventSource', {
        configurable: true,
        value: function () {

            return source;
        },
    });
    t.after(() => {

        if (original) Object.defineProperty(globalThis, 'EventSource', original);
        else Reflect.deleteProperty(globalThis, 'EventSource');
    });

    const output: string[] = [];

    const done = stream(
        { experimentId: 'demo', message: 'test' },
        (session) => output.push(session.sessionId),
        (event) => {

            if (event.type === 'agent.message') output.push(event.message);
        },
    );

    function emit(type: string, message: string, sessionId = 'run') {

        const data = JSON.stringify({ type, message, sessionId, experimentId: 'demo', eventId: 'id', timestamp: new Date().toISOString() });

        source.onmessage(new MessageEvent('message', { data }));
    }

    return { events, emit, done, output, response, fetch, close };
}

test('waits for the live connection and preserves early chunks only for the matching session', async (t) => {

    const { events, emit, done, output, response, fetch, close } = openStream(t);

    assert.equal(fetch.mock.callCount(), 0);
    events.dispatchEvent(new Event('connected'));
    events.dispatchEvent(new Event('connected'));
    assert.equal(fetch.mock.callCount(), 1);
    emit('agent.message', 'unrelated', 'other');
    emit('agent.message', 'Hello');
    emit('agent.message', ' world');
    emit('agent.completed', '');
    response.resolve(Response.json({ result: { data: { sessionId: 'run' } } }));
    await done;
    assert.deepEqual(output, ['run', 'Hello', ' world']);
    assert.equal(close.mock.callCount(), 1);
});

test('stream failure closes the connection without resending the prompt', async (t) => {

    const { events, done, close, fetch } = openStream(t);

    events.dispatchEvent(new Event('serialized-error'));
    await assert.rejects(done, /Lost the live connection/);
    assert.equal(close.mock.callCount(), 1);
    assert.equal(fetch.mock.callCount(), 0);
});

test('subscribes to buffered session events after the experiment is created and closes on abort', async (t) => {

    const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');

    const source = Object.assign(new EventTarget(), { close: t.mock.fn() });

    Object.defineProperty(globalThis, 'EventSource', {
        configurable: true,
        value: function (url: string) {

            assert.deepEqual(JSON.parse(decodeURIComponent(url.split('?input=')[1])), { experimentId: 'exp', sessionId: 'run' });

            return source;
        },
    });
    t.after(() => {

        if (original) Object.defineProperty(globalThis, 'EventSource', original);
        else Reflect.deleteProperty(globalThis, 'EventSource');
    });

    const ctrl = new AbortController();

    const onLost = t.mock.fn();

    const connected = watchEvents('exp', { onEvent: t.mock.fn(), onLost }, ctrl.signal, 'run');

    source.dispatchEvent(new Event('connected'));
    await connected;
    ctrl.abort();
    assert.equal(source.close.mock.callCount(), 1);
    assert.equal(onLost.mock.callCount(), 0);
});
