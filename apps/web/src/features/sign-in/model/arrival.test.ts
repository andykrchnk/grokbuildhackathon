import assert from 'node:assert/strict';
import { test } from 'node:test';

test('what happened on the way is told once and not again after a reload or in a copied link', async (t) => {

    const kept = new Map([['axial.account.deleted', 'deleted']]);

    const replaceState = t.mock.fn();

    const state = { key: 'entry' };

    const page = {
        window: { location: { pathname: '/', search: '?design=crane&sign-in=canceled&with=github', hash: '' }, history: { state, replaceState } },
        sessionStorage: {
            getItem: (key: string) => kept.get(key) ?? null,
            removeItem: (key: string) => kept.delete(key),
            setItem: (key: string, value: string) => kept.set(key, value),
        },
    };

    for (const [name, value] of Object.entries(page)) {

        const original = Object.getOwnPropertyDescriptor(globalThis, name);

        Object.defineProperty(globalThis, name, { configurable: true, value });
        t.after(() => {

            if (original) Object.defineProperty(globalThis, name, original);
            else Reflect.deleteProperty(globalThis, name);
        });
    }

    // The page looks at its address when this module loads.
    const { endArrival, noteDeleted, useArrival } = await import('./arrival.ts');

    assert.deepEqual(useArrival.getState(), { failure: { error: 'canceled', provider: 'github' }, deleting: false, confirmed: false, deleted: 'deleted' });
    assert.deepEqual(
        replaceState.mock.calls.map((call) => call.arguments),
        [[state, '', '/?design=crane']],
    );
    assert.equal(kept.size, 0);

    endArrival();
    assert.deepEqual(useArrival.getState(), { failure: undefined, deleting: false, confirmed: false, deleted: undefined });

    noteDeleted('closed');
    assert.deepEqual([...kept.values()], ['closed']);
});
