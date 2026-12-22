import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { DesignError, removeDesign, renameDesign } from './designs.ts';

const design = { id: 'crane', name: 'Tower crane', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z' };

function answer(t: TestContext, respond: () => Response) {

    const posts: { url: string; body: unknown }[] = [];

    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {

        assert.equal(init.method, 'POST');
        posts.push({ url, body: JSON.parse(String(init.body)) });

        return respond();
    });

    return posts;
}

test('renaming posts the new name and returns the stored project', async (t) => {

    const posts = answer(t, () => Response.json({ result: { data: design } }));

    assert.deepEqual(await renameDesign({ designId: 'crane', name: 'Tower crane' }), design);
    assert.deepEqual(posts, [{ url: '/trpc/design.rename', body: { designId: 'crane', name: 'Tower crane' } }]);
});

test('removing posts only the id of that project', async (t) => {

    const posts = answer(t, () => Response.json({ result: { data: { designId: 'crane' } } }));

    await removeDesign('crane');
    assert.deepEqual(posts, [{ url: '/trpc/design.remove', body: { designId: 'crane' } }]);
});

test('a project somebody else already removed counts as removed, but cannot be renamed', async (t) => {

    answer(t, () => Response.json({}, { status: 404 }));

    await removeDesign('crane');
    await assert.rejects(renameDesign({ designId: 'crane', name: 'Lever' }), (error: unknown) => error instanceof DesignError && error.kind === 'not-found');
});

test('a running project and a silent server are told apart', async (t) => {

    let status = 409;

    answer(t, () => Response.json({}, { status }));

    const kind = (expected: string) => (error: unknown) => error instanceof DesignError && error.kind === expected;

    await assert.rejects(removeDesign('crane'), kind('busy'));
    await assert.rejects(renameDesign({ designId: 'crane', name: 'Lever' }), kind('busy'));

    status = 500;

    await assert.rejects(removeDesign('crane'), kind('unavailable'));
});
