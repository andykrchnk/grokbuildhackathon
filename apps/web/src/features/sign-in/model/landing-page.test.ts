import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { ownerKey } from '../../../shared/lib/personal-settings.ts';

const page = await readFile(new URL('../../../../public/welcome/index.html', import.meta.url), 'utf8');

/** Runs the first script of the landing page and tells where it leads. */
function open({ pathname, owner, storage = true }: { pathname: string; owner?: string; storage?: boolean }) {

    const went: string[] = [];

    const classes: string[] = [];

    const window = {
        location: { pathname, replace: (to: string) => went.push(to) },
        document: { documentElement: { classList: { add: (name: string) => classes.push(name) } } },
        get localStorage() {

            if (!storage) throw new Error('blocked');

            return { getItem: (key: string) => (key === ownerKey ? (owner ?? null) : null) };
        },
    };

    runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(page)![1]!, window);
    assert.deepEqual(classes, ['js']);

    return went;
}

test('leads whoever is signed in from the start page into the app', () => {

    assert.deepEqual(open({ pathname: '/', owner: 'ana' }), ['/sign-in']);
});

test('leads to pages that the app has', async () => {

    const routes = await readFile(new URL('../../../routeTree.gen.ts', import.meta.url), 'utf8');

    for (const path of ['/sign-in', '/privacy']) {

        assert.ok(page.includes(`href="${path}"`));
        assert.ok(routes.includes(`path: '${path}',`));
    }
});

test('stays for visitors, at its own address and in a browser that keeps nothing', () => {

    assert.deepEqual(open({ pathname: '/' }), []);
    assert.deepEqual(open({ pathname: '/welcome', owner: 'ana' }), []);
    assert.deepEqual(open({ pathname: '/', owner: 'ana', storage: false }), []);
});
