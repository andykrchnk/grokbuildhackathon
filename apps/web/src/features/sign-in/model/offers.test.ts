import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { keepOffering, RENEW_OFFER_MS } from './offers.ts';

/** A page whose focus the test moves, and an offer that stays open like the browser's own until it is settled. */
function open(t: TestContext, { focused, refused = { current: false } }: { focused: boolean; refused?: { current: boolean } }) {

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

    const listeners = new Set<() => void>();

    const offers: PromiseWithResolvers<void>[] = [];

    const stop = keepOffering(
        () => {

            const pending = Promise.withResolvers<void>();

            offers.push(pending);

            return pending.promise;
        },
        refused,
        { hasFocus: () => focused, addEventListener: (_, listener) => void listeners.add(listener), removeEventListener: (_, listener) => void listeners.delete(listener) },
    );

    t.after(stop);

    return {
        offers,
        listeners,
        stop,
        wait: (ms: number) => t.mock.timers.tick(ms),
        blur() {

            focused = false;
        },
        focus() {

            focused = true;
            listeners.forEach((listener) => listener());
        },
        async end(error: Error) {

            offers.at(-1)?.reject(error);
            await new Promise((resolve) => setImmediate(resolve));
        },
    };
}

const named = (name: string) => Object.assign(new Error(name), { name });

test('someone at the sign-in screen always has an offer with a fresh challenge', (t) => {

    const page = open(t, { focused: true });

    assert.equal(page.offers.length, 1);

    page.wait(RENEW_OFFER_MS - 1);
    assert.equal(page.offers.length, 1);

    page.wait(1);
    assert.equal(page.offers.length, 2);

    page.wait(RENEW_OFFER_MS);
    assert.equal(page.offers.length, 3);
});

test('a page nobody looks at asks for nothing, however long it stays open', (t) => {

    const page = open(t, { focused: false });

    page.wait(10 * RENEW_OFFER_MS);
    assert.equal(page.offers.length, 0);

    page.focus();
    assert.equal(page.offers.length, 1);
});

test('a page left behind renews its offer once, when the person comes back', (t) => {

    const page = open(t, { focused: true });

    page.blur();
    page.wait(10 * RENEW_OFFER_MS);
    assert.equal(page.offers.length, 1);

    page.focus();
    assert.equal(page.offers.length, 2);
});

test('coming back while the offer is still good does not ask again', (t) => {

    const page = open(t, { focused: true });

    page.blur();
    page.wait(RENEW_OFFER_MS / 2);
    page.focus();
    page.focus();
    assert.equal(page.offers.length, 1);
});

test('a refused offer is the last one, also after the form was used', async (t) => {

    const refused = { current: false };

    const page = open(t, { focused: true, refused });

    await page.end(named('NotAllowedError'));
    page.wait(3 * RENEW_OFFER_MS);
    page.focus();
    assert.equal(page.offers.length, 1);

    // A sign-in attempt pauses the offers and starts them anew.
    t.mock.timers.reset();
    page.stop();
    assert.equal(open(t, { focused: true, refused }).offers.length, 0);
});

test('an offer that failed or gave way to another request is made again', async (t) => {

    const page = open(t, { focused: true });

    await page.end(named('AbortError'));
    page.wait(RENEW_OFFER_MS);
    assert.equal(page.offers.length, 2);

    await page.end(named('AuthError'));
    page.wait(RENEW_OFFER_MS);
    assert.equal(page.offers.length, 3);
});

test('leaving the screen ends the offers', (t) => {

    const page = open(t, { focused: true });

    page.stop();
    page.wait(3 * RENEW_OFFER_MS);
    page.focus();
    assert.equal(page.offers.length, 1);
    assert.equal(page.listeners.size, 0);
});
