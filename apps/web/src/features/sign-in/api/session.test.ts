import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { focusManager, QueryClient, QueryObserver } from '@tanstack/react-query';

import { openSession, SESSION_KEY, sessionQuery } from './session.ts';

const ANA = { username: 'ana' };

const signedIn = () => Response.json(ANA);

const signedOut = () => Response.json({ error: 'Not signed in' }, { status: 401 });

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Watches the session like the gate does, against a server whose answer the test changes. */
async function watch(t: TestContext, answer: () => Response | Promise<Response>) {

    const server = { answer, checks: 0 };

    t.mock.method(globalThis, 'fetch', async (path: string) => {

        assert.equal(path, '/auth/me');
        server.checks++;

        return server.answer();
    });

    const client = new QueryClient();

    const observer = new QueryObserver(client, { ...sessionQuery, retryDelay: 1 });

    client.mount();
    t.after(observer.subscribe(() => undefined));
    t.after(() => {

        client.clear();
        client.unmount();
        focusManager.setFocused(undefined);
    });

    await settle();

    return {
        client,
        server,
        session: () => observer.getCurrentResult(),
        async returnToTab() {

            focusManager.setFocused(false);
            focusManager.setFocused(true);
            await settle();
        },
    };
}

test('a server that cannot be reached does not count as signed out', async (t) => {

    const { server, session } = await watch(t, () => {

        throw new TypeError('Failed to fetch');
    });

    assert.equal(session().data, undefined);
    assert.equal(session().isError, false);
    assert.ok(session().failureCount > 1);

    server.answer = () => new Response('Bad gateway', { status: 502 });
    await settle();
    assert.equal(session().data, undefined);
    assert.equal(session().isError, false);

    server.answer = signedIn;
    await settle();
    assert.deepEqual(session().data, ANA);
});

test('a refused session is signed out at once', async (t) => {

    const { server, session } = await watch(t, signedOut);

    assert.equal(session().data, null);
    assert.equal(server.checks, 1);
});

test('a tab at the sign-in screen notices a sign-in made in another tab', async (t) => {

    const { server, session, returnToTab } = await watch(t, signedOut);

    server.answer = signedIn;
    await returnToTab();
    assert.deepEqual(session().data, ANA);
});

test('a signed-in tab does not ask again each time it is opened', async (t) => {

    const { server, returnToTab } = await watch(t, signedIn);

    await returnToTab();
    assert.equal(server.checks, 1);
});

test('a slow check from before the sign-in does not undo it', async (t) => {

    const late = Promise.withResolvers<Response>();

    const { client, server, session, returnToTab } = await watch(t, signedOut);

    server.answer = () => late.promise;
    await returnToTab();
    await openSession(client, ANA);
    late.resolve(signedOut());
    await settle();

    assert.deepEqual(client.getQueryData(SESSION_KEY), ANA);
    assert.deepEqual(session().data, ANA);
});
