import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AgentModel, ConnectionStatus, OtherConnection, ProviderOption } from '@repo/types';

import { canResume, doubtKey, formReducer, hasStoredKey, pickModel, readForm, reconnect, startForm, typesModel, type FormEvent, type FormState } from './form.ts';

const key = 'sk-secret-1234567890';

const status: ConnectionStatus = { place: 'computer', chosen: true, ready: true, others: [], options: [] };

const openai: ProviderOption = { id: 'openai', name: 'OpenAI', detail: '', needs: 'key', keyHint: 'sk-', available: true };

const anthropic: ProviderOption = { id: 'anthropic', name: 'Anthropic', detail: '', needs: 'key', keyHint: 'sk-ant-', available: true };

const xai: ProviderOption = { id: 'xai', name: 'xAI', detail: '', needs: 'key', keyHint: 'xai-', available: true };

const custom: ProviderOption = { id: 'custom', name: 'Own server', detail: '', needs: 'address', available: true };

const models: AgentModel[] = [
    { id: 'gpt-6.2-mini', label: 'GPT-6.2 mini', detail: '' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', detail: '', recommended: true },
];

const run = (state: FormState, ...events: FormEvent[]) => events.reduce(formReducer, state);

const checked = () => run(startForm('openai', status), { type: 'edit', field: 'apiKey', value: key }, { type: 'check' }, { type: 'answer', turn: 2, check: { ok: true, models } });

test('a check loads the models and picks the recommended one', () => {

    const state = checked();

    assert.equal(state.stage, 'checked');
    assert.equal(state.model, 'gpt-6.2-sol');
    assert.deepEqual(readForm(state, { option: openai, stored: false }), { input: { provider: 'openai', apiKey: key, model: 'gpt-6.2-sol' } });
});

test('a model is kept while it is offered, then the suggested one is picked', () => {

    assert.equal(pickModel(models, undefined, 'gpt-6.2-mini'), 'gpt-6.2-mini');
    assert.equal(pickModel(models, 'gpt-6.2-mini', 'gone'), 'gpt-6.2-mini');
    assert.equal(pickModel(models, 'gone', 'gone'), 'gpt-6.2-sol');
    assert.equal(pickModel([models[0]]), 'gpt-6.2-mini');
    // A provider that lists nothing leaves the name to the user.
    assert.equal(pickModel([], 'llama'), 'llama');
    assert.equal(pickModel([]), '');
});

test('the key is dropped once it is connected, and only then', () => {

    const saving = run(checked(), { type: 'save' });

    const problem = { code: 'no_credit' as const, title: 'No credit', detail: '', steps: [] };

    const done = formReducer(saving, { type: 'answer', turn: saving.turn, check: { ok: true, models } });

    assert.equal(done.stage, 'done');
    assert.ok(!JSON.stringify(done).includes(key));

    const refused = formReducer(saving, { type: 'answer', turn: saving.turn, check: { ok: false, problem } });

    assert.deepEqual([refused.stage, refused.apiKey, refused.problem?.code], ['checked', key, 'no_credit']);

    const failed = formReducer(saving, { type: 'fail', turn: saving.turn, message: 'No answer.' });

    assert.deepEqual([failed.stage, failed.failure], ['checked', 'No answer.']);
});

test('a refused key has to be entered and checked again', () => {

    const saving = run(checked(), { type: 'save' });

    const refused = formReducer(saving, { type: 'answer', turn: saving.turn, check: { ok: false, problem: { code: 'key_refused', title: 'Key refused', detail: '', steps: [] } } });

    assert.equal(refused.stage, 'edit');
    assert.equal(run(refused, { type: 'edit', field: 'apiKey', value: key + '2' }).problem, undefined);
});

test('a late answer to an older entry is ignored', () => {

    const asked = run(startForm('openai', status), { type: 'edit', field: 'apiKey', value: key }, { type: 'check' });

    const changed = run(asked, { type: 'edit', field: 'apiKey', value: key + '2' });

    assert.equal(formReducer(changed, { type: 'answer', turn: asked.turn, check: { ok: true, models } }), changed);
    assert.equal(formReducer(changed, { type: 'fail', turn: asked.turn, message: 'No answer.' }), changed);
});

test('a wrong entry names its field before anything is sent', () => {

    const enter = (apiKey: string) => readForm(run(startForm('openai', status), { type: 'edit', field: 'apiKey', value: apiKey }), { option: openai, stored: false });

    assert.deepEqual(enter('  '), { field: 'apiKey', message: 'Enter a key first.' });
    assert.deepEqual(enter('short'), { field: 'apiKey', message: 'This key is too short.' });
    assert.deepEqual(enter('sk-with a space'), { field: 'apiKey', message: 'A key has no spaces or special letters.' });

    const address = readForm(run(startForm('custom', status), { type: 'edit', field: 'baseUrl', value: 'localhost' }), { option: custom, stored: false });

    assert.equal('field' in address && address.field, 'baseUrl');
    assert.equal('field' in readForm({ ...checked(), model: '' }, { option: openai, stored: false }), true);
});

test('a stored key may stay as it is, but only for its own provider', () => {

    const own: ConnectionStatus = { ...status, provider: 'openai', source: 'own', model: 'gpt-6.2-mini', keyEnding: '7890' };

    assert.equal(hasStoredKey(own, 'openai'), true);
    assert.equal(hasStoredKey(own, 'xai'), false);
    assert.equal(hasStoredKey({ ...own, source: 'server' }, 'openai'), false);
    assert.deepEqual(readForm(startForm('openai', own), { option: openai, stored: true }), { input: { provider: 'openai' } });
});

test('an own server starts at the address in use, else at the usual one', () => {

    assert.equal(startForm('custom', status).baseUrl, 'http://localhost:11434/v1');
    assert.equal(startForm('custom', { ...status, provider: 'custom', source: 'own', baseUrl: 'http://localhost:1234/v1' }).baseUrl, 'http://localhost:1234/v1');
});

test('another server starts without the model of the one before, another key keeps it', () => {

    const server = run(
        startForm('custom', status),
        { type: 'edit', field: 'baseUrl', value: 'http://localhost:1234/v1' },
        { type: 'check' },
        { type: 'answer', turn: 2, check: { ok: true, models } },
    );

    const withKey = run(server, { type: 'edit', field: 'apiKey', value: key });

    assert.equal(withKey.model, 'gpt-6.2-sol');

    const moved = run(withKey, { type: 'edit', field: 'baseUrl', value: 'http://localhost:8080/v1' }, { type: 'check' });

    // It lists no models, so the user enters one.
    assert.equal(formReducer(moved, { type: 'answer', turn: moved.turn, check: { ok: true, models: [] } }).model, '');
});

const unreachable = { code: 'unreachable' as const, title: 'The provider cannot be reached', detail: '', steps: [] };

/** An own server that is not there, or that says something else when it is asked for its models. */
const unlisted = (id: 'custom' | 'openai' = 'custom') => {

    const asked = run(startForm(id, status), { type: 'edit', field: 'apiKey', value: key }, { type: 'check' });

    return formReducer(asked, { type: 'answer', turn: asked.turn, check: { ok: false, problem: unreachable } });
};

test('a server that gives no list can be tried with a model the user names', () => {

    const asked = unlisted();

    assert.deepEqual([asked.stage, typesModel(asked), asked.problem?.code], ['edit', true, 'unreachable']);

    const named = run(asked, { type: 'model', value: 'qwen3:8b' });

    assert.equal(named.stage, 'checked');
    assert.deepEqual(readForm(named, { option: custom, stored: false }), {
        input: { provider: 'custom', apiKey: key, baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b' },
    });

    // Without a name only a new check can help, for a server that was started in the meantime.
    assert.equal(run(named, { type: 'model', value: ' ' }).stage, 'edit');

    const listed = run(asked, { type: 'check' });

    const answered = formReducer(listed, { type: 'answer', turn: listed.turn, check: { ok: true, models } });

    assert.deepEqual([answered.stage, typesModel(answered), answered.model], ['checked', false, 'gpt-6.2-sol']);
});

test('a named model stays while the key changes or the try fails, but not for another address', () => {

    const named = run(unlisted(), { type: 'model', value: 'qwen3:8b' });

    const saving = run(named, { type: 'save' });

    const refused = formReducer(saving, { type: 'answer', turn: saving.turn, check: { ok: false, problem: unreachable } });

    assert.deepEqual([refused.stage, refused.model, refused.problem?.code], ['checked', 'qwen3:8b', 'unreachable']);

    const other = run(refused, { type: 'edit', field: 'apiKey', value: key + '2' });

    assert.deepEqual([other.stage, other.model], ['checked', 'qwen3:8b']);

    const moved = run(other, { type: 'edit', field: 'baseUrl', value: 'http://localhost:1234/v1' });

    assert.deepEqual([moved.stage, moved.model, typesModel(moved)], ['edit', '', false]);
});

test('a provider with a known address always has a list', () => {

    assert.equal(typesModel(unlisted('openai')), false);
});

test('a missing model is asked for in the way it is entered', () => {

    const asked = run(startForm('custom', status), { type: 'check' });

    const empty = formReducer(asked, { type: 'answer', turn: asked.turn, check: { ok: true, models: [] } });

    assert.equal(typesModel(empty), true);
    assert.deepEqual(readForm(empty, { option: custom, stored: false }), { field: 'model', message: 'Enter the name of a model first.' });
    assert.deepEqual(readForm({ ...checked(), model: '' }, { option: openai, stored: false }), { field: 'model', message: 'Choose a model first.' });
});

test('a key of another company is noticed before it is sent there', () => {

    const options = [openai, anthropic, xai, custom];

    assert.equal(doubtKey(key, openai, options), undefined);
    assert.match(doubtKey('sk-ant-123456', openai, options) ?? '', /Anthropic, not OpenAI/);
    assert.match(doubtKey('xai-123456', anthropic, options) ?? '', /xAI, not Anthropic/);
    assert.match(doubtKey('abc-123456', openai, options) ?? '', /usually start with sk-/);
    assert.equal(doubtKey('', openai, options), undefined);
    assert.equal(doubtKey('anything', custom, options), undefined);
});

test('what is connected beside the one in use keeps its key, model and address in the form', () => {

    const others: OtherConnection[] = [
        { provider: 'openai', source: 'own', model: 'gpt-6.2-mini', keyEnding: '7890', ready: true },
        { provider: 'custom', source: 'own', model: 'qwen3:8b', baseUrl: 'http://localhost:1234/v1', ready: true },
        { provider: 'xai', source: 'server', model: 'grok-4.7', ready: true },
    ];

    const now: ConnectionStatus = { ...status, provider: 'grok-build', source: 'own', others };

    assert.deepEqual([hasStoredKey(now, 'openai'), startForm('openai', now).model], [true, 'gpt-6.2-mini']);
    assert.deepEqual([startForm('custom', now).baseUrl, startForm('custom', now).model], ['http://localhost:1234/v1', 'qwen3:8b']);
    // The one of the server is not theirs, so they start with an empty form.
    assert.deepEqual([hasStoredKey(now, 'xai'), startForm('xai', now).model], [false, '']);
    assert.deepEqual(
        [openai, custom, xai, anthropic].map((option) => canResume(now, option)),
        [true, true, false, false],
    );
    assert.equal(canResume(status, custom), false);
});

test('only connecting says that it is for a team, not the check before it', () => {

    const context = { option: openai, stored: false, team: true };

    const entered = run(startForm('openai', status), { type: 'edit', field: 'apiKey', value: key });

    assert.deepEqual(readForm(entered, context), { input: { provider: 'openai', apiKey: key } });
    assert.deepEqual(readForm(checked(), context), { input: { provider: 'openai', apiKey: key, model: 'gpt-6.2-sol', team: true } });
});

test('a connected provider is used as it is, and a tool may have lost its model', () => {

    const claude: ProviderOption = { id: 'claude-code', name: 'Claude Code', detail: '', needs: 'sign-in', available: true };

    assert.deepEqual(reconnect({ provider: 'custom', source: 'own', model: 'qwen3:8b', baseUrl: 'http://localhost:1234/v1', ready: true }, custom), {
        provider: 'custom',
        model: 'qwen3:8b',
        baseUrl: 'http://localhost:1234/v1',
    });
    assert.deepEqual(reconnect({ provider: 'claude-code', source: 'own', model: 'opus-5.6', ready: true }, claude), { provider: 'claude-code' });
});
