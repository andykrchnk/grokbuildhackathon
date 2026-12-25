import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ConnectionStatus, OtherConnection } from '@repo/types';

import { connectionIdentity, gateFor, modelsAfter, pollEvery } from './gate.ts';

const status = (change: Partial<ConnectionStatus> = {}): ConnectionStatus => ({ place: 'computer', chosen: true, ready: true, others: [], options: [], ...change });

const first = { failed: false, before: false };

const problem = { code: 'rate_limited' as const, title: 'Limit reached', detail: 'Try again at 18:00.', steps: [] };

test('the app asks for an AI first where nothing was chosen', () => {

    for (const place of ['computer', 'server'] as const) {

        assert.equal(gateFor(status({ place, chosen: false, ready: false }), first), 'choose');
        assert.equal(gateFor(status({ place }), first), 'open');
    }
});

test('on a server "Not now" is enough, and removing the AI later does not lock the projects away', () => {

    const none = { chosen: false, ready: false };

    assert.equal(gateFor(status({ ...none, place: 'server' }), { failed: false, before: true }), 'open');
    assert.equal(gateFor(status({ ...none, place: 'computer' }), { failed: false, before: true }), 'choose');
});

test('a provider that stopped working does not lock the designs away', () => {

    assert.equal(gateFor(status({ ready: false, problem }), first), 'open');
});

test('the app waits for a first answer, but not for a server that gives none', () => {

    assert.equal(gateFor(undefined, first), 'wait');
    assert.equal(gateFor(undefined, { failed: true, before: false }), 'open');
    // A choice that is open stays open while the server is away.
    assert.equal(gateFor(status({ chosen: false }), { failed: true, before: true }), 'choose');
});

test('somebody who was in before does not wait', () => {

    assert.equal(gateFor(undefined, { failed: false, before: true }), 'open');
});

test('a tool that has not answered yet is asked about again soon', () => {

    const codex = { id: 'codex' as const, name: 'Codex', detail: '', needs: 'sign-in' as const, available: true, problem: { ...problem, code: 'timed_out' as const } };

    assert.equal(pollEvery({ status: status({ options: [{ ...codex, pending: true }] }), failed: false }), 3000);
    // One that gave up waits for the user.
    assert.equal(pollEvery({ status: status({ options: [codex] }), failed: false }), false);
});

test('the status is asked for often only while a sign-in waits', () => {

    const often = pollEvery({ status: status({ ready: false, signIn: { provider: 'grok-build', url: 'https://auth.x.ai/device' } }), failed: false });

    assert.equal(often, 1500);

    for (const other of [status({ ready: false, problem }), status({ problem })]) assert.ok(Number(pollEvery({ status: other, failed: false })) > 1500);

    assert.equal(pollEvery({ status: status(), failed: false }), false);
    assert.ok(Number(pollEvery({ failed: true })) > 1500);
});

test('another provider, model or key is another connection; a passing problem is not', () => {

    const before = connectionIdentity(status({ provider: 'openai', source: 'own', model: 'gpt-6.2-sol', keyEnding: 'abcd' }));

    assert.equal(connectionIdentity(status({ provider: 'openai', source: 'own', model: 'gpt-6.2-sol', keyEnding: 'abcd', problem })), before);
    assert.notEqual(connectionIdentity(status({ provider: 'openai', source: 'own', model: 'gpt-6.2-sol', keyEnding: 'wxyz' })), before);
    assert.notEqual(connectionIdentity(status({ provider: 'grok-build', source: 'server' })), before);
});

test('another AI for a team is read without dropping the models on show, another one in use drops them', () => {

    const claude: OtherConnection = { provider: 'claude-code', source: 'own', model: 'opus-5.6', ready: true };

    const alone = status({ provider: 'openai', source: 'own', model: 'gpt-6.2-sol' });

    const both = { ...alone, others: [claude] };

    assert.equal(modelsAfter(undefined, alone), undefined);
    assert.equal(modelsAfter(alone, { ...alone, problem }), undefined);
    assert.equal(modelsAfter(alone, both), 'refresh');
    assert.equal(modelsAfter(both, alone), 'refresh');
    assert.equal(modelsAfter(both, { ...both, others: [{ ...claude, model: 'sonnet-5.1' }] }), 'refresh');
    // Its models are the same while it has a problem.
    assert.equal(modelsAfter(both, { ...both, others: [{ ...claude, ready: false, problem }] }), undefined);
    assert.equal(modelsAfter(both, { ...both, provider: 'claude-code', model: 'opus-5.6', others: [{ provider: 'openai', source: 'own', ready: true }] }), 'reset');
    assert.equal(connectionIdentity(alone), connectionIdentity(both));
});
