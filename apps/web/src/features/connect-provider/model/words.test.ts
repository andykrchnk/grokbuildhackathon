import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ConnectionStatus, ProviderOption } from '@repo/types';

import { afterRemoving, beforeConnecting, beforeUsing, currentName, formTitle, keyPlace, modelInUse, ownership, terminalTitle, whileSigningIn } from './words.ts';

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

test('using a tool names who gets the work and whose limits it uses', () => {

    assert.match(beforeUsing({ name: 'Codex' }), /designs go to Codex, and each run counts toward the limits of your account/);
});

test('commands for a tool on a server are not meant for the computer of the user', () => {

    assert.equal(terminalTitle('computer'), 'Run in a terminal');
    assert.match(terminalTitle('server'), /on the server/);
});

test('the model in use has a name also when the tool chooses it', () => {

    assert.equal(modelInUse({ ...status, provider: 'grok-build', model: 'default' }), 'Default model of Grok Build');
    assert.equal(modelInUse({ ...status, provider: 'custom', model: 'qwen3:8b', baseUrl: 'http://localhost:11434/v1' }), 'qwen3:8b at http://localhost:11434/v1');
    assert.equal(modelInUse({ ...status, provider: 'demo' }), '');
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

test('the code of a sign-in page is told, because that page speaks of a terminal', () => {

    assert.match(whileSigningIn('https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH'), /shows the code ABCD-EFGH, .*You need no terminal\./);

    for (const url of [undefined, 'https://cursor.com/loginDeepControl?challenge=1', 'https://accounts.x.ai/oauth2/device?user_code=%3Cb%3Eclick%20here'])
        assert.equal(whileSigningIn(url), 'Finish signing in in the browser tab that opened. This page goes on by itself.');
});
