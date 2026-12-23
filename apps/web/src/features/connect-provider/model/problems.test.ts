import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AgentProblemCodeZod, type AgentProblem, type AgentProblemCode, type ConnectionStatus, type ProviderOption } from '@repo/types';

import { actionsFor, canTalk, causedRun, placeholderFor, problemOf, signInTool, tellsProblem, toolBadge, toolState } from './problems.ts';

const problem = (code: AgentProblemCode): AgentProblem => ({ code, title: 'Title', detail: 'Detail', steps: [] });

const grok: ProviderOption = { id: 'grok-build', name: 'Grok Build', detail: '', needs: 'sign-in', canSignIn: true, available: true };

const codex: ProviderOption = { id: 'codex', name: 'Codex', detail: '', needs: 'sign-in', available: true };

const options: ProviderOption[] = [
    grok,
    codex,
    ...(['openai', 'xai', 'openrouter'] as const).map((id) => ({ id, name: id, detail: '', needs: 'key' as const, available: true })),
    { id: 'custom', name: 'Own server', detail: '', needs: 'address', available: true },
    { id: 'demo', name: 'Demo', detail: '', needs: 'nothing', available: true },
];

const status: ConnectionStatus = { place: 'computer', chosen: true, ready: true, options };

const kinds = (code: AgentProblemCode, provider: ConnectionStatus['provider'], source: ConnectionStatus['source'] = 'own') =>
    actionsFor(problem(code), { provider, source, options }).map(({ kind }) => kind);

test('every problem offers a way on, and always one to another provider', () => {

    for (const code of AgentProblemCodeZod.options) {

        for (const provider of [undefined, ...options.map(({ id }) => id)]) {

            for (const source of ['own', 'server'] as const) {

                const actions = actionsFor(problem(code), { provider, source, options });

                assert.ok(actions.length > 0 && actions.length <= 3, code);
                assert.ok(
                    actions.some(({ kind }) => kind === 'choose'),
                    code,
                );
                assert.equal(new Set(actions.map(({ label }) => label)).size, actions.length, code);
            }

            assert.match(placeholderFor(problem(code), { provider, options }), /^[A-Z].*…$/);
        }
    }
});

test('the first action is the one that solves the problem', () => {

    assert.equal(kinds('not_signed_in', 'grok-build')[0], 'sign-in');
    assert.equal(kinds('sign_in_failed', 'grok-build')[0], 'sign-in');
    assert.equal(kinds('cli_missing', 'grok-build')[0], 'check');
    assert.equal(kinds('key_refused', 'openai')[0], 'edit');
    assert.equal(kinds('model_unavailable', 'openrouter')[0], 'edit');
    assert.equal(kinds('no_credit', 'xai')[0], 'check');
    assert.equal(kinds('not_connected', undefined)[0], 'choose');
});

test('a tool the app cannot sign in to is checked after its steps were followed', () => {

    assert.deepEqual(kinds('not_signed_in', 'codex'), ['check', 'choose']);
    assert.equal(signInTool({ provider: 'grok-build', options }), 'grok-build');
    // A failed sign-in to Grok Build while a key is in use.
    assert.equal(signInTool({ provider: 'openai', options }), 'grok-build');
    assert.equal(signInTool({ provider: 'openai', options: [codex] }), undefined);
});

test('a notice about a lost tool can be ended where the server brings a provider', () => {

    assert.deepEqual(kinds('not_connected', 'openai', 'server'), ['choose', 'accept']);
    assert.deepEqual(kinds('not_connected', undefined), ['choose']);

    // For everything else that provider is what does not work.
    for (const code of AgentProblemCodeZod.options) if (code !== 'not_connected') assert.ok(!kinds(code, 'openai', 'server').includes('accept'), code);
});

test('nobody is sent to change a key that is not theirs', () => {

    for (const code of AgentProblemCodeZod.options) assert.ok(!kinds(code, 'openai', 'server').includes('edit'), code);

    // A tool has no key at all.
    assert.ok(!kinds('key_refused', 'grok-build').includes('edit'));
});

test('an own server that does not answer may have another address', () => {

    assert.deepEqual(kinds('unreachable', 'custom'), ['check', 'edit', 'choose']);
    assert.deepEqual(kinds('unreachable', 'openai'), ['check', 'choose']);
});

test('the composer names the tool to install, update or sign in to', () => {

    assert.equal(placeholderFor(problem('cli_missing'), { provider: 'codex', options }), 'Install Codex to start…');
    assert.equal(placeholderFor(problem('not_signed_in'), { provider: 'grok-build', options }), 'Sign in to Grok Build to start…');
    assert.equal(placeholderFor(problem('not_connected'), { options }), 'Choose an AI provider to start…');
    assert.equal(placeholderFor(problem('key_refused'), { provider: 'openai', options }), 'Fix the API key to start…');
    // Neither has a key to fix: a tool whose account may not use it, and one that is no longer offered.
    assert.equal(placeholderFor(problem('not_allowed'), { provider: 'codex', options }), 'Fix the AI provider to start…');
    assert.equal(placeholderFor(problem('not_allowed'), { options }), 'Choose an AI provider to start…');
});

test('a connection that is not ready always has a reason to show', () => {

    assert.equal(problemOf({ ready: true }), undefined);
    assert.equal(problemOf({ ready: false })?.code, 'not_connected');
    assert.equal(problemOf({ ready: true, problem: problem('rate_limited') })?.code, 'rate_limited');
});

test('the overview does not tell a problem twice', () => {

    const lead = { ...grok, recommended: true };

    const of = (code: AgentProblemCode, provider: ConnectionStatus['provider'], change: Partial<ProviderOption> = {}) =>
        tellsProblem({ ...status, ready: false, provider, problem: problem(code), options: [{ ...lead, ...change }, ...options.slice(1)] });

    assert.equal(tellsProblem(status), false);
    assert.equal(of('not_connected', undefined), false);
    // The panel of Grok Build right below has the state and the button.
    assert.equal(of('not_signed_in', 'grok-build', { available: false, problem: problem('not_signed_in') }), false);
    assert.equal(of('rate_limited', 'grok-build'), true);
    assert.equal(of('key_refused', 'openai'), true);
});

test('a run that failed because of the provider is recognized by its reason', () => {

    const refused: AgentProblem = { ...problem('key_refused'), title: 'The API key was refused', detail: 'xAI does not accept this key.' };

    assert.equal(causedRun(refused, 'xAI does not accept this key. The latest version that builds is saved, so you can continue from it.'), true);
    assert.equal(causedRun(refused, 'The API key was refused. xAI does not accept this key.'), true);
    // Another failure keeps its own box.
    assert.equal(causedRun(refused, 'The design source could not be read.'), false);
    assert.equal(causedRun(refused, undefined), false);
    assert.equal(causedRun({ ...refused, detail: '' }, 'Generation timed out.'), false);
});

test('only a provider that answers questions offers a talk', () => {

    assert.deepEqual([...options.map(({ id }) => id), undefined].filter(canTalk), ['openai', 'xai', 'openrouter', 'custom']);
});

test('a tool shows where it stands', () => {

    const label = (change: Partial<ConnectionStatus>, option: Partial<ProviderOption> = {}) => toolBadge(toolState({ ...status, ...change }, { ...grok, ...option })).label;

    const signedOut = { available: false, problem: problem('not_signed_in') };

    assert.equal(label({}), 'Ready');
    assert.equal(label({ signIn: { provider: 'grok-build', url: 'https://auth.x.ai/device' } }, signedOut), 'Signing in');
    assert.equal(label({ signIn: { provider: 'codex', url: 'https://auth.openai.com' } }, signedOut), 'Signed out');
    assert.equal(label({}, { available: false, problem: problem('cli_missing') }), 'Not installed');
    assert.equal(label({}, { available: false, problem: problem('cli_outdated') }), 'Update needed');
    assert.equal(label({}, { available: false, problem: problem('cli_broken') }), 'Not working');
    assert.equal(label({}, { available: false, problem: problem('not_allowed') }), 'Not available');
    // It is installed, but nothing says that it works.
    assert.equal(label({}, { pending: true, problem: problem('timed_out') }), 'Checking');
    assert.equal(label({}, { problem: problem('timed_out') }), 'Not answering');
    assert.equal(label({}, { problem: problem('provider_failed') }), 'Not answering');
    assert.notEqual(toolState(status, { ...codex, problem: problem('timed_out') }).state, 'ready');
    // The failure is told on the status, while the option only knows that nobody is signed in.
    assert.equal(label({ ready: false, problem: problem('sign_in_failed') }, signedOut), 'Sign-in failed');
    assert.equal(label({ ready: false, problem: problem('sign_in_failed') }, { ...signedOut, canSignIn: false }), 'Signed out');
});
