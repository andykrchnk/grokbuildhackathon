import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { checkConnection, ConnectionError, fetchConnection, finishSignIn, removeConnection, startSignIn } from './connection.ts';

const key = 'sk-secret-1234567890';

function answer(t: TestContext, reply: () => Response | Promise<Response>) {

    return t.mock.method(globalThis, 'fetch', async () => reply()).mock;
}

const trpcError = (code: string, message: string, status = 400) => Response.json({ error: { message, code: -32600, data: { code, httpStatus: status } } }, { status });

test('a check sends the key in the body only', async (t) => {

    const mock = answer(t, () => Response.json({ result: { data: { ok: true, models: [], model: 'gpt-6.2-sol' } } }));

    assert.deepEqual(await checkConnection({ provider: 'openai', apiKey: key }), { ok: true, models: [], model: 'gpt-6.2-sol' });

    const [url, init] = mock.calls[0].arguments as unknown as [string, RequestInit];

    assert.equal(url, '/trpc/connection.check');
    assert.deepEqual(JSON.parse(String(init.body)), { provider: 'openai', apiKey: key });
});

test('a server that is down is told apart from a provider that does not work', async (t) => {

    // The development proxy answers 500 without a body, a real one 502 with a page.
    for (const reply of [() => new Response('', { status: 500 }), () => new Response('<html>', { status: 502 }), () => Promise.reject(new TypeError('Failed to fetch'))]) {

        answer(t, reply);
        await assert.rejects(fetchConnection(), (error) => error instanceof ConnectionError && error.unreachable);
        t.mock.restoreAll();
    }
});

test('an error never repeats what was sent', async (t) => {

    answer(t, () => trpcError('BAD_REQUEST', 'Invalid input: ' + key));
    await assert.rejects(
        checkConnection({ provider: 'openai', apiKey: key }),
        (error: ConnectionError) => !error.unreachable && !JSON.stringify([error.message, error.stack]).includes(key),
    );

    t.mock.restoreAll();
    answer(t, () => Promise.reject(Object.assign(new TypeError('Failed'), { cause: key })));
    await assert.rejects(checkConnection({ provider: 'openai', apiKey: key }), (error: ConnectionError) => error.cause === undefined);
});

test('a refusal meant for people keeps its words', async (t) => {

    answer(t, () => trpcError('PRECONDITION_FAILED', 'Grok Build is not installed.', 412));
    await assert.rejects(startSignIn('grok-build'), /Grok Build is not installed/);
});

test('somebody who has to wait for others is not told that they tried too often', async (t) => {

    const words = 'Several people are signing in to Grok Build right now. Try again in a few minutes.';

    answer(t, () => trpcError('TOO_MANY_REQUESTS', words, 429));
    await assert.rejects(startSignIn('grok-build'), { message: words });

    t.mock.restoreAll();
    answer(t, () => trpcError('TOO_MANY_REQUESTS', '', 429));
    await assert.rejects(startSignIn('grok-build'), { message: 'Too many attempts. Wait a minute, then try again.' });
});

test('a sign-in link must be https', async (t) => {

    answer(t, () => Response.json({ result: { data: { provider: 'grok-build', url: 'javascript:alert(1)' } } }));
    await assert.rejects(startSignIn('grok-build'), ConnectionError);
});

test('a sign-in says whether it shows a code or asks for one', async (t) => {

    for (const signIn of [
        { provider: 'grok-build', url: 'https://auth.test/device' },
        { provider: 'claude-code', url: 'https://auth.test/authorize', asksForCode: true },
        { provider: 'codex', url: 'https://auth.test/device', code: 'ABCD-EFGHI' },
    ] as const) {

        answer(t, () => Response.json({ result: { data: signIn } }));
        assert.deepEqual(await startSignIn(signIn.provider), signIn);
        t.mock.restoreAll();
    }
});

test('the code of a sign-in goes out in the body only, and no error repeats it', async (t) => {

    const code = 'one-time-code#state';

    const mock = answer(t, () => trpcError('BAD_REQUEST', 'Invalid input: ' + code));

    await assert.rejects(finishSignIn(code), (error: ConnectionError) => !JSON.stringify([error.message, error.stack]).includes(code));

    const [url, init] = mock.calls[0].arguments as unknown as [string, RequestInit];

    assert.equal(url, '/trpc/connection.finishSignIn');
    assert.deepEqual(JSON.parse(String(init.body)), { code });
});

test('one of several providers is removed by its name, and the one in use without one', async (t) => {

    const status = { place: 'computer', chosen: false, ready: false, others: [], options: [] };

    const mock = answer(t, () => Response.json({ result: { data: status } }));

    await removeConnection('openai');
    await removeConnection();

    const sent = mock.calls.map(({ arguments: [url, init] }) => [url, JSON.parse(String((init as RequestInit).body))] as unknown);

    assert.deepEqual(sent, [
        ['/trpc/connection.remove', { provider: 'openai' }],
        ['/trpc/connection.remove', {}],
    ]);
});

test('a server from before several providers has no others', async (t) => {

    answer(t, () => Response.json({ result: { data: { place: 'computer', chosen: true, provider: 'openai', source: 'own', ready: true, options: [] } } }));
    assert.deepEqual((await fetchConnection()).others, []);
});
