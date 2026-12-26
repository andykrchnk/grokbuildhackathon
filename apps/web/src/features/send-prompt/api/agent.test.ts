import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { ChatError, loadModels, sendMessage, watchEvents } from './agent.ts';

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

const answer = (t: TestContext, body: unknown, status = 200) => t.mock.method(globalThis, 'fetch', async () => Response.json(body, { status }));

test('the models come with every AI that a team can run on', async (t) => {

    const models = [{ id: 'grok-4.7', label: 'Grok 4.7', detail: '' }];

    const crew = [
        { provider: 'grok-build', name: 'Grok Build', models },
        { provider: 'claude-code', name: 'Claude Code', models: [], program: true },
    ];

    answer(t, { result: { data: { models, teams: true, additions: true, provider: 'grok-build', crew, programs: 1 } } });
    assert.deepEqual(await loadModels(), { models, teams: true, additions: true, provider: 'grok-build', crew, programs: 1 });

    // A server that knows nothing of teams with several of them.
    answer(t, { result: { data: { models } } });
    assert.deepEqual(await loadModels(), { models, teams: false, additions: false, crew: [] });
});

test('a message that is refused because of the team says what to change', async (t) => {

    const input = { designId: 'design', clientMessageId: 'c4a7e1f0-3c0c-4a57-9d3f-0a8f5a1f2b11', message: 'Build a rover' };

    const reason = 'The AI of Reviewer is not connected any more. Choose another one in Your team.';

    answer(t, { error: { message: reason, code: -32600 } }, 400);
    await assert.rejects(sendMessage(input), (error) => error instanceof ChatError && error.message === reason);

    answer(t, { error: { message: '[{"code":"custom"}]', code: -32600 } }, 400);
    await assert.rejects(sendMessage(input), /Could not reach the design agent/);
});
