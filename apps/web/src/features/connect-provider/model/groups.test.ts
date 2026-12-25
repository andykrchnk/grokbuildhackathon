import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProviderOption } from '@repo/types';

import { groupProviders, teamOptions } from './groups.ts';

const option = (id: ProviderOption['id'], needs: ProviderOption['needs'], change: Partial<ProviderOption> = {}): ProviderOption => ({
    id,
    name: id,
    detail: '',
    needs,
    available: true,
    ...change,
});

const options = [
    option('grok-build', 'sign-in', { recommended: true, canSignIn: true }),
    option('claude-code', 'sign-in'),
    option('codex', 'sign-in', { available: false }),
    option('xai', 'key'),
    option('openai', 'key'),
    option('custom', 'address'),
    option('demo', 'nothing'),
];

const ids = (group: { options: readonly ProviderOption[] }) => group.options.map(({ id }) => id);

test('tools come first in the order of the server, and one that is not installed stays in its place', () => {

    const { tools, keys, servers } = groupProviders({ place: 'computer', options });

    assert.deepEqual(ids(tools), ['grok-build', 'claude-code', 'codex']);
    assert.deepEqual(ids(keys), ['xai', 'openai']);
    assert.deepEqual(ids(servers), ['custom']);
});

test('on a server the tools are not on the computer of the user', () => {

    assert.equal(groupProviders({ place: 'computer', options }).tools.title, 'Tools on your computer');
    assert.equal(groupProviders({ place: 'server', options }).tools.title, 'Tools on this server');
});

test('a server that offers only Grok Build says where the other tools work', () => {

    const hosted = options.filter(({ id }) => id !== 'claude-code' && id !== 'codex');

    assert.equal(groupProviders({ place: 'server', options: hosted }).hasToolsElsewhere, true);
    // A server can offer some of them too: to its operator, or to everybody.
    assert.equal(groupProviders({ place: 'server', options }).hasToolsElsewhere, false);
    assert.equal(groupProviders({ place: 'server', options: [...hosted, option('claude-code', 'sign-in', { canSignIn: true })] }).hasToolsElsewhere, false);
    assert.equal(groupProviders({ place: 'computer', options: hosted }).hasToolsElsewhere, false);
});

test('a team is offered only what can build with others, without the one in use and the demo', () => {

    const able = options.map((entry) => ({ ...entry, teams: entry.id !== 'codex' }));

    const offered = (provider?: ProviderOption['id']) => teamOptions({ provider, options: able }).map(({ id }) => id);

    assert.deepEqual(offered('grok-build'), ['claude-code', 'xai', 'openai', 'custom']);
    assert.deepEqual(offered('openai'), ['grok-build', 'claude-code', 'xai', 'custom']);
    assert.deepEqual(offered(), ['grok-build', 'claude-code', 'xai', 'openai', 'custom']);
    // An older server does not say which ones can.
    assert.deepEqual(teamOptions({ provider: 'xai', options }), []);
});
