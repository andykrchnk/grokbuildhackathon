import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { focusManager, MutationObserver, notifyManager, QueryClient, QueryObserver } from '@tanstack/react-query';

import type { Account } from '@repo/types';

import { ownerKey, personalSettings } from '../../../shared/lib/personal-settings.ts';

import { deletion, isSomebodyElse, openSession, recheck, SESSION_KEY, sessionQuery, startOver, watchOtherTabs, type Session } from './session.ts';

const ANA: Account = { username: 'acct:ana', name: 'Ana', role: 'member', provider: 'google' };

const BEN: Account = { username: 'ben', name: 'ben', role: 'admin' };

const signedIn = () => Response.json(ANA);

const signedOut = () => Response.json({ error: 'Not signed in', providers: ['github', 'google', 'myspace'], passwords: true }, { status: 401 });

const impatient = { ...sessionQuery, retryDelay: 1 };

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const storageOf = (kept: Map<string, string>) => ({
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
});

/** What a browser keeps for all its tabs, and one tab in it. Every test starts with a new one. */
function openBrowser(t: TestContext) {

    const kept = new Map<string, string>();

    const forNextPage = new Map<string, string>();

    const replace = t.mock.fn();

    const window = Object.assign(new EventTarget(), { location: { replace } });

    for (const [name, value] of Object.entries({ window, localStorage: storageOf(kept), sessionStorage: storageOf(forNextPage) }))
        Object.defineProperty(globalThis, name, { configurable: true, value });

    return {
        kept,
        forNextPage,
        replace,
        /** Another tab signs somebody in, or out without a name. The browser tells every tab but that one. */
        async signInElsewhere(username?: string) {

            if (username) kept.set(ownerKey, username);
            else kept.delete(ownerKey);

            window.dispatchEvent(Object.assign(new Event('storage'), { key: ownerKey }));
            await settle();
        },
    };
}

/** Watches the session like the gate does, against a server whose answer the test changes. */
async function watch(t: TestContext, answer: () => Response | Promise<Response>, browser = openBrowser(t)) {

    const server = {
        answer,
        checks: 0,
        /** The answer to a deletion, and what was sent for it. */
        erase: (): Response | Promise<Response> => Response.json({ ok: true }),
        sent: undefined as unknown,
    };

    t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {

        if (path === '/auth/account/delete') {

            server.sent = JSON.parse(String(init.body));

            return server.erase();
        }

        assert.equal(path, '/auth/me');
        server.checks++;

        return server.answer();
    });

    const client = new QueryClient();

    const observer = new QueryObserver(client, impatient);

    /** Every state the gate draws. React learns about a change a moment later as well. */
    const seen: (Session | undefined)[] = [];

    client.mount();
    watchOtherTabs(client);
    t.after(observer.subscribe(notifyManager.batchCalls(() => void seen.push(observer.getCurrentResult().data))));
    t.after(() => {

        client.clear();
        client.unmount();
        focusManager.setFocused(undefined);
    });

    await settle();

    return {
        browser,
        client,
        seen,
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

    const { client, server, returnToTab } = await watch(t, signedIn);

    await returnToTab();
    await returnToTab();
    assert.equal(server.checks, 1);

    // Another tab may have failed to note who signed in there, so a look at the tab asks once in a while.
    client.setQueryData(SESSION_KEY, (session: Session | undefined) => session, { updatedAt: Date.now() - 61_000 });
    await returnToTab();
    await returnToTab();
    assert.equal(server.checks, 2);
});

test('an open tab notices at once that another tab signed in somebody else', async (t) => {

    const { browser, server, session } = await watch(t, signedIn);

    // Her own second tab changes nothing.
    await browser.signInElsewhere(ANA.username);
    assert.equal(server.checks, 1);

    server.answer = () => Response.json(BEN);
    await browser.signInElsewhere(BEN.username);
    assert.equal(isSomebodyElse(session().data!), true);
});

test('a tab that was asleep meanwhile notices it when somebody comes back to it', async (t) => {

    const { browser, server, session, returnToTab } = await watch(t, signedIn);

    browser.kept.set(ownerKey, BEN.username);
    server.answer = () => Response.json(BEN);
    await returnToTab();
    assert.equal(isSomebodyElse(session().data!), true);
});

test('signing out in one tab signs out the others', async (t) => {

    const { browser, server, session } = await watch(t, signedIn);

    server.answer = signedOut;
    await browser.signInElsewhere(undefined);
    assert.equal(session().data?.state, 'out');
});

test('a page that is leaving does not come back', async (t) => {

    const { browser, client, server, session, returnToTab } = await watch(t, signedIn);

    client.setQueryData(SESSION_KEY, { state: 'leaving' });
    await browser.signInElsewhere(BEN.username);
    await returnToTab();
    recheck(client);
    await settle();

    assert.deepEqual(session().data, { state: 'leaving' });
    assert.equal(server.checks, 1);
});

test('a sign-in on this page tells the other tabs who it is', async (t) => {

    const { browser, client } = await watch(t, signedOut);

    // With a password, a passkey or as the local developer.
    await openSession(client, BEN);
    assert.equal(browser.kept.get(ownerKey), BEN.username);
});

test('somebody else starts with settings of their own, also on a fresh page, and starts over once', async (t) => {

    const browser = openBrowser(t);

    const first = await watch(t, signedIn, browser);

    browser.kept.set(personalSettings.team, 'on');
    first.client.clear();

    // Her session ran out. Ben signs in with a service, which ends on a fresh page.
    const fresh = await watch(t, () => Response.json(BEN), browser);

    assert.equal(isSomebodyElse(fresh.session().data!), true);
    // Until everything of hers is gone, nobody is told that these are his.
    assert.equal(browser.kept.get(ownerKey), ANA.username);

    startOver(BEN.username);
    assert.equal(browser.kept.size, 0);
    assert.deepEqual(browser.replace.mock.calls[0]?.arguments, ['/']);
    fresh.client.clear();

    const { session } = await watch(t, () => Response.json(BEN), browser);

    assert.equal(isSomebodyElse(session().data!), false);
    assert.equal(browser.kept.get(ownerKey), BEN.username);

    // Another tab of hers wakes up later. What he chose since is his.
    browser.kept.set(personalSettings.team, 'on');
    startOver(BEN.username);
    assert.equal(browser.kept.get(personalSettings.team), 'on');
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

/** Ana presses the button in the dialog. Answers with the error it shows. */
async function remove(client: QueryClient) {

    const failure = await new MutationObserver(client, deletion(client, impatient)).mutate({ username: ANA.username, word: 'delete' }).catch((error: Error) => error);

    await settle();

    return failure instanceof Error ? failure.message : undefined;
}

const CLOSED = 'Your account is closed. The server deletes the rest by itself.';

const gone = (browser: ReturnType<typeof openBrowser>) => ({
    next: Object.fromEntries(browser.forNextPage),
    kept: [...browser.kept.keys()],
    left: browser.replace.mock.calls.map((call) => call.arguments[0]),
});

test('a deletion names the account of the page and leaves nothing of it in the browser', async (t) => {

    const { browser, client, server, session } = await watch(t, signedIn);

    browser.kept.set(personalSettings.model, 'fast');
    browser.kept.set('axial.connection.chosen.' + ANA.username, '1');

    assert.equal(await remove(client), undefined);
    assert.deepEqual(server.sent, { username: ANA.username, word: 'delete' });
    assert.equal(session().data?.state, 'leaving');
    assert.deepEqual(gone(browser), { next: { 'axial.account.deleted': 'deleted' }, kept: [], left: ['/sign-in'] });
});

test('a deletion that does not reach the account of the page finds out who is signed in now', async (t) => {

    const { browser, client, server, session } = await watch(t, signedIn);

    const words = 'Another account is signed in now, so nothing was deleted.';

    server.erase = () => Response.json({ error: words, code: 'other' }, { status: 409 });
    server.answer = () => Response.json(BEN);

    assert.equal(await remove(client), words);
    assert.equal(isSomebodyElse(session().data!), true);
    assert.equal(browser.forNextPage.size, 0);
});

test('a deletion that broke off after the account was closed says so', async (t) => {

    const { browser, client, server } = await watch(t, signedIn);

    server.erase = () => Response.json({ error: CLOSED, code: 'closed' }, { status: 500 });
    await remove(client);

    assert.deepEqual(gone(browser), { next: { 'axial.account.deleted': 'closed' }, kept: [], left: ['/sign-in'] });
});

test('when the answer to a deletion gets lost, the page finds out whether the account is still there', async (t) => {

    const lost = [() => Promise.reject(new TypeError('Failed to fetch')), () => new Response('<html>', { status: 502 })];

    for (const erase of lost) {

        const { browser, client, seen, server, session } = await watch(t, signedIn);

        server.erase = erase;
        assert.match((await remove(client)) ?? '', /Try again/);
        assert.equal(session().data?.state, 'in');
        assert.equal(browser.replace.mock.callCount(), 0);

        // The network is away for a while, and by then the account is closed.
        server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
        await remove(client);
        assert.equal(session().fetchStatus, 'fetching');
        assert.equal(browser.replace.mock.callCount(), 0);

        server.answer = signedOut;
        await settle();
        assert.deepEqual(gone(browser), { next: { 'axial.account.deleted': 'closed' }, kept: [], left: ['/sign-in'] });
        // Not even for a moment does it look like a session that ran out.
        assert.ok(!seen.some((state) => state?.state === 'out'));
        t.mock.restoreAll();
    }
});

test('a deletion that is refused because nobody is signed in shows the sign-in screen', async (t) => {

    const { browser, client, server, session } = await watch(t, signedIn);

    server.erase = signedOut;
    server.answer = signedOut;
    await remove(client);

    assert.equal(session().data?.state, 'out');
    assert.equal(browser.forNextPage.size, 0);
});

test('while an account is being deleted, its ended session does not look like a sign-out', async (t) => {

    const late = Promise.withResolvers<Response>();

    const { browser, client, seen, server, returnToTab } = await watch(t, signedIn);

    server.erase = () => late.promise;
    server.answer = signedOut;

    const removed = remove(client);

    await settle();
    // The page still asks for other things, and each of them is refused now.
    recheck(client);
    client.setQueryData(SESSION_KEY, (session: Session | undefined) => session, { updatedAt: Date.now() - 61_000 });
    await returnToTab();
    late.resolve(Response.json({ ok: true }));
    await removed;

    assert.ok(!seen.some((session) => session?.state === 'out'));
    assert.equal(browser.forNextPage.get('axial.account.deleted'), 'deleted');
});

test('a deletion that needs a fresh sign-in keeps the page as it is', async (t) => {

    const { client, server, session } = await watch(t, signedIn);

    const before = session().data;

    server.erase = () => Response.json({ error: 'For your safety, sign in with Google again.', code: 'sign_in_again' }, { status: 403 });
    await remove(client);

    assert.deepEqual(session().data, { ...before, deleting: false });
    assert.equal(server.checks, 1);
});
