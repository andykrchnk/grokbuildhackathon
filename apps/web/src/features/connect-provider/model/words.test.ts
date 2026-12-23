import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ConnectionStatus, ProviderOption } from '@repo/types';

import { afterRemoving, beforeConnecting, currentName, formTitle, keyPlace, ownership } from './words.ts';

const options: ProviderOption[] = [
    { id: 'grok-build', name: 'Grok Build', detail: '', needs: 'sign-in', available: true },
    { id: 'openai', name: 'OpenAI', detail: '', needs: 'key', available: true },
    { id: 'custom', name: 'Own server', detail: '', needs: 'address', available: true },
    { id: 'demo', name: 'Demo', detail: '', needs: 'nothing', available: true },
];

const status: ConnectionStatus = { place: 'computer', chosen: true, ready: true, source: 'own', options };

test('it is said where a key is kept', () => {

    assert.match(keyPlace('computer'), /this computer/);
    assert.match(keyPlace('server'), /encrypted on this server/);
});

test('connecting names the test request and who gets the work', () => {

    const { cost, data } = beforeConnecting(options[1]);

    assert.match(cost, /one tiny test request to OpenAI/);
    assert.match(data, /prompts and designs go to OpenAI/);
    assert.match(beforeConnecting(options[2]).data, /go to your server/);
});

test('whose connection it is never mixes up the user and the server', () => {

    assert.equal(ownership({ ...status, provider: 'openai', keyEnding: 'abcd' }), 'Your key, ending in abcd');
    assert.match(ownership({ ...status, provider: 'openai', source: 'server', place: 'server' }), /by this server/);
    assert.match(ownership({ ...status, provider: 'grok-build' }), /Your account, signed in on this computer/);
    assert.match(ownership({ ...status, provider: 'grok-build', place: 'server' }), /Your account, signed in on this server/);
    assert.match(ownership({ ...status, provider: 'custom' }), /without a key/);
    assert.match(ownership({ ...status, provider: 'demo' }), /script/);
    assert.equal(currentName({ provider: 'openai', options }), 'OpenAI');
    assert.equal(currentName({ options }), undefined);
});

test('removing says what comes next', () => {

    assert.match(afterRemoving({ ...status, place: 'server', fallback: 'grok-build' }), /Grok Build again/);
    assert.match(afterRemoving(status), /choose a provider again/);
    assert.match(afterRemoving({ ...status, place: 'server' }), /No run can start/);
});

test('the form is named after the provider, or says that the server is any', () => {

    assert.equal(formTitle(options[1]), 'Connect OpenAI');
    assert.equal(formTitle(options[2]), 'Connect a local or other server');
});
