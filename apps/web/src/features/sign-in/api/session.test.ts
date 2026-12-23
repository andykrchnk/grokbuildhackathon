import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { focusManager, QueryClient, QueryObserver } from '@tanstack/react-query';

import type { Account } from '@repo/types';

import { isSomebodyElse, openSession, SESSION_KEY, sessionQuery } from './session.ts';

const ANA: Account = { username: 'acct:ana', name: 'Ana', role: 'member', provider: 'google' };

const BEN: Account = { username: 'ben', name: 'ben', role: 'admin' };

const signedIn = () => Response.json(ANA);

const signedOut = () => Response.json({ error: 'Not signed in', providers: ['github', 'google', 'myspace'], passwords: true }, { status: 401 });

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
    assert.equal(session().data?.state, 'in');
});

test('a refused session is signed out at once', async (t) => {

    const { server, session } = await watch(t, signedOut);

    assert.equal(session().data?.state, 'out');
    assert.equal(server.checks, 1);
});

test('a tab at the sign-in screen notices a sign-in made in another tab', async (t) => {

    const { server, session, returnToTab } = await watch(t, signedOut);

    server.answer = signedIn;
    await returnToTab();
    assert.equal(session().data?.state, 'in');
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

    assert.deepEqual(client.getQueryData(SESSION_KEY), { state: 'in', account: ANA, last: undefined });
    assert.equal(session().data?.state, 'in');
});

test('the first answer already names the ways to sign in, only those this page knows and in its own order', async (t) => {

    const { session } = await watch(t, signedOut);

    assert.deepEqual(session().data, { state: 'out', providers: ['google', 'github'], passwords: true, last: undefined });
});

test('a server that names no way to sign in still gets the password form', async (t) => {

    for (const answer of [() => Response.json({ error: 'Not signed in' }, { status: 401 }), () => new Response('Unauthorized', { status: 401 })]) {

        const { session } = await watch(t, answer);

        assert.deepEqual(session().data, { state: 'out', providers: [], passwords: true, last: undefined });
        t.mock.restoreAll();
    }
});

test('a server without a sign-in opens the app without an account', async (t) => {

    const { session } = await watch(t, () => Response.json({ username: null, open: true }));

    assert.deepEqual(session().data, { state: 'in' });
});

test('a page never goes on with the work of one person for another', async (t) => {

    const { client, server, session } = await watch(t, signedIn);

    const current = () => {

        const data = session().data;

        assert.ok(data);

        return data;
    };

    server.answer = signedOut;
    await client.invalidateQueries({ queryKey: SESSION_KEY });
    assert.equal(current().state, 'out');

    // Ana again: her page goes on where it was.
    await openSession(client, ANA);
    await settle();
    assert.equal(isSomebodyElse(current()), false);

    server.answer = signedOut;
    await client.invalidateQueries({ queryKey: SESSION_KEY });
    // Each look at the sign-in screen is a new answer, and Ana's work is still there.
    await client.invalidateQueries({ queryKey: SESSION_KEY });
    await openSession(client, BEN);
    await settle();
    assert.equal(isSomebodyElse(current()), true);

    // Also when Ben signed in in another tab.
    client.setQueryData(SESSION_KEY, { state: 'in', account: ANA });
    server.answer = () => Response.json(BEN);
    await client.invalidateQueries({ queryKey: SESSION_KEY });
    assert.equal(isSomebodyElse(current()), true);
});
