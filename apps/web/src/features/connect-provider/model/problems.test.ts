import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AgentProblemCodeZod, type AgentProblem, type AgentProblemCode, type ConnectionStatus, type OtherConnection, type ProviderOption } from '@repo/types';

import {
    actionsFor,
    canTalk,
    causedRun,
    codeProblem,
    connectionOf,
    isInUse,
    otherFor,
    ownOthers,
    placeholderFor,
    placeOfLead,
    problemOf,
    providerBadge,
    signInTool,
    tellsProblem,
    toolBadge,
    toolState,
} from './problems.ts';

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

const status: ConnectionStatus = { place: 'computer', chosen: true, ready: true, others: [], options };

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

test('a failed sign-in belongs to one tool, also where the app can sign in to several', () => {

    const claude: ProviderOption = { id: 'claude-code', name: 'Claude Code', detail: '', needs: 'sign-in', canSignIn: true, available: true };

    const failed = problem('sign_in_failed');

    const states = (claudeProblem: AgentProblem | undefined, provider?: ConnectionStatus['provider']) => {

        const now = { ...status, provider, problem: failed, options: [grok, { ...claude, problem: claudeProblem }] };

        return { of: now.options.map((option) => toolState(now, option).state), next: signInTool(now) };
    };

    // The option says so itself.
    assert.deepEqual(states(failed), { of: ['ready', 'failed'], next: 'claude-code' });
    // Only the status does. The one in use is the likely one, else the first.
    assert.deepEqual(states(undefined, 'claude-code'), { of: ['ready', 'failed'], next: 'claude-code' });
    assert.deepEqual(states(undefined), { of: ['failed', 'ready'], next: 'grok-build' });
});

test('a code that did not work is told from the status, whoever it says it of', () => {

    const claude: ProviderOption = { id: 'claude-code', name: 'Claude Code', detail: '', needs: 'sign-in', canSignIn: true, available: true };

    const failed = { ...problem('sign_in_failed'), title: 'The sign-in failed', detail: 'The code was wrong.' };

    const told = (now: Partial<ConnectionStatus>, claudeProblem?: AgentProblem) =>
        codeProblem({ ...status, ...now, options: [grok, { ...claude, problem: claudeProblem }] }, 'claude-code');

    assert.equal(told({}), undefined);
    assert.equal(told({ problem: problem('not_connected') }), undefined);
    assert.equal(told({}, failed), 'The sign-in failed. The code was wrong.');
    assert.equal(told({ problem: failed }, problem('not_signed_in')), 'The sign-in failed. The code was wrong.');
    // It was cancelled in another tab, or its program needs longer than the server waits.
    assert.match(told({ problem: problem('not_connected') }, problem('not_signed_in')) ?? '', /has ended/);
    assert.match(told({ signIn: { provider: 'claude-code', url: 'https://auth.test', asksForCode: true } }, problem('not_signed_in')) ?? '', /no answer yet/);
});

test('a tool in use that needs a new sign-in shows that sign-in, although it still counts as ready', () => {

    const claude: ProviderOption = { id: 'claude-code', name: 'Claude Code', detail: '', needs: 'sign-in', canSignIn: true, available: true };

    const inUse = (now: Partial<ConnectionStatus>, claudeProblem?: AgentProblem, pending?: boolean) => {

        const option = { ...claude, problem: claudeProblem, pending };

        return isInUse({ ...status, provider: 'claude-code', source: 'own', ...now, options: [grok, option] }, option);
    };

    const waiting = (provider: 'claude-code' | 'grok-build') => ({ provider, url: 'https://auth.test', asksForCode: true });

    assert.equal(inUse({}), true);
    // A run found out that the sign-in is over. Its files are still there, so only the new sign-in changes how the tool stands.
    assert.equal(inUse({ problem: problem('not_signed_in') }), true);
    assert.equal(inUse({ problem: problem('not_signed_in'), signIn: waiting('claude-code') }), false);
    assert.equal(inUse({ problem: problem('sign_in_failed') }, problem('sign_in_failed')), false);
    // It works until it says otherwise, also while another tool is signed in to.
    assert.equal(inUse({}, undefined, true), true);
    assert.equal(inUse({ signIn: waiting('grok-build') }), true);
    assert.equal(inUse({ ready: false }), false);
    assert.equal(inUse({ source: 'server' }), false);
    assert.equal(inUse({ provider: 'openai' }), false);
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

const mine: OtherConnection = { provider: 'openai', source: 'own', model: 'gpt-6.2-sol', keyEnding: 'abcd', ready: true };

const theirs: OtherConnection = { provider: 'xai', source: 'server', model: 'grok-4.7', ready: true };

test('a connection of the user is found in use and beside it, and what the server brings is not theirs', () => {

    const now: ConnectionStatus = { ...status, provider: 'grok-build', source: 'own', model: 'default', others: [mine, theirs] };

    assert.equal(connectionOf(now, 'grok-build')?.model, 'default');
    assert.equal(connectionOf(now, 'openai')?.keyEnding, 'abcd');
    assert.equal(connectionOf(now, 'xai'), undefined);
    assert.equal(connectionOf(now, 'openrouter'), undefined);
    assert.equal(connectionOf({ ...now, source: 'server' }, 'grok-build'), undefined);
    assert.deepEqual(ownOthers(now), [mine]);
    // Agents of a team can run on the one of the server too.
    assert.equal(otherFor(now, 'xai', { team: true }), theirs);
    assert.equal(otherFor(now, 'xai'), undefined);
});

test('the list marks what else is connected, and says what a tool of them is missing', () => {

    const now: ConnectionStatus = { ...status, provider: 'grok-build', source: 'own', others: [mine, theirs, { provider: 'codex', source: 'own', ready: false }] };

    const label = (id: ProviderOption['id'], { team = false, change = {} }: { team?: boolean; change?: Partial<ProviderOption> } = {}) =>
        providerBadge(now, { ...options.find((option) => option.id === id)!, ...change }, { team })?.label;

    assert.equal(label('grok-build'), 'In use');
    assert.equal(label('openai'), 'Connected');
    assert.equal(label('openrouter'), undefined);
    assert.equal(label('xai'), undefined);
    assert.equal(label('xai', { team: true }), 'Connected');
    assert.equal(label('codex', { change: { problem: problem('not_signed_in') } }), 'Signed out');
    assert.equal(label('codex'), 'Needs attention');
    assert.equal(providerBadge({ ...now, others: [{ ...mine, ready: false }] }, options[2])?.label, 'Needs attention');
    assert.equal(providerBadge({ ...now, ready: false }, grok)?.label, 'Needs attention');
});

test('the recommended tool is a row once it is connected and well', () => {

    const lead = { ...grok, recommended: true };

    const beside = (change: Partial<OtherConnection> = {}): ConnectionStatus => ({
        ...status,
        provider: 'openai',
        source: 'own',
        others: [{ provider: 'grok-build', source: 'own', ready: true, ...change }],
    });

    assert.equal(placeOfLead({ ...status, provider: 'grok-build', source: 'own' }, lead), 'above');
    assert.equal(placeOfLead(status, lead), 'panel');
    assert.equal(placeOfLead(beside(), lead), 'row');
    assert.equal(placeOfLead(beside({ ready: false }), lead), 'panel');
    // The one of the server can be picked for an agent, also by whoever has no sign-in of their own.
    assert.equal(placeOfLead(beside({ source: 'server' }), { ...lead, problem: problem('not_signed_in') }, { team: true }), 'row');
    assert.equal(placeOfLead(beside({ source: 'server' }), lead), 'panel');
});
