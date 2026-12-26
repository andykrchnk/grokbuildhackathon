import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { AgentModel, AgentProblemCode, ConnectionStatus, ProviderId, TeamProvider } from '@repo/types';

import { aiGroups, aiOf, AS_LEAD, hasWords, paceOf, type AiGroup } from './team-ai.ts';

const model = (id: string, label: string, more: Partial<AgentModel> = {}): AgentModel => ({ id, label, detail: '', ...more });

const grok: TeamProvider = { provider: 'grok-build', name: 'Grok Build', models: [model('grok-4.7', 'Grok 4.7'), model('grok-mini', 'Grok Mini')] };

const claude: TeamProvider = { provider: 'claude-code', name: 'Claude Code', models: [model('opus', 'Opus 5.6'), model('fable', 'Fable', { highUsage: true })] };

const own: TeamProvider = { provider: 'custom', name: 'Local or other server', models: [] };

const mixed = { models: grok.models, provider: grok.provider, crew: [grok, claude, own] };

const names: Partial<Record<ProviderId, string>> = { 'grok-build': 'Grok Build', 'claude-code': 'Claude Code', codex: 'Codex' };

/** Grok Build is in use, and the others are connected beside it. */
function connection(others: Partial<Record<ProviderId, AgentProblemCode | 'fine'>>, inUse?: AgentProblemCode) {

    const problem = (code?: string) => (code && code !== 'fine' ? { problem: { code: code as AgentProblemCode, title: 'Title', detail: '', steps: [] } } : {});

    return {
        provider: 'grok-build',
        ...problem(inUse),
        others: Object.entries(others).map(([provider, code]) => ({ provider: provider as ProviderId, source: 'own', ready: code === 'fine', ...problem(code) })),
        options: Object.entries(names).map(([id, name]) => ({ id: id as ProviderId, name, detail: '', needs: 'sign-in', available: true, teams: id !== 'codex' })),
    } satisfies Pick<ConnectionStatus, 'provider' | 'problem' | 'others' | 'options'>;
}

const read = (groups: readonly AiGroup[]) => groups.map(({ heading, options }) => ({ heading, options: options.map(({ label }) => label) }));

const option = (groups: readonly AiGroup[], id: string) => groups.flatMap(({ options }) => options).find((one) => one.id === id);

test('models stand under the name of their AI, the one of the lead first and each with its default first', () => {

    assert.deepEqual(read(aiGroups(mixed)), [
        { heading: 'Grok Build', options: ['Grok 4.7', 'Grok Mini'] },
        { heading: 'Claude Code', options: ['Opus 5.6', 'Fable (high usage)'] },
        // It names no models.
        { heading: 'Local or other server', options: ['Default model'] },
    ]);
});

test('with one AI alone nothing is said about whose models these are', () => {

    for (const offers of [
        { models: grok.models, provider: grok.provider, crew: [grok] },
        // A server that does not name the AI in use.
        { models: grok.models, crew: [] },
    ]) {

        const groups = aiGroups(offers);

        assert.deepEqual(read(groups), [{ heading: undefined, options: ['Grok 4.7', 'Grok Mini'] }]);
        assert.deepEqual(
            groups[0]?.options.map(({ closed, full }) => [closed, full]),
            [
                ['Grok 4.7', 'Grok 4.7'],
                ['Grok Mini', 'Grok Mini'],
            ],
        );
        assert.equal(groups[0]?.name, undefined);
    }

    // One default is no choice.
    assert.deepEqual(aiGroups({ models: [], provider: 'custom', crew: [own] }), []);
    assert.deepEqual(aiGroups({ models: [], crew: [] }), []);
});

test('the closed control names the AI only when it is not the one of the lead', () => {

    const groups = aiGroups(mixed);

    assert.deepEqual(
        groups.flatMap(({ options }) => options.map(({ closed }) => closed)),
        ['Grok 4.7', 'Grok Mini', 'Opus 5.6 · Claude Code', 'Fable · Claude Code (high usage)', 'Default model · Local or other server'],
    );
    // A list without headings has to name all of them.
    assert.equal(groups[0]?.options[0]?.full, 'Grok 4.7 · Grok Build');
});

test('a picked model brings its AI, where the server names it', () => {

    const groups = aiGroups(mixed);

    assert.deepEqual(option(groups, 'grok-build/grok-4.7')?.choice, { provider: 'grok-build', model: 'grok-4.7' });
    assert.deepEqual(option(groups, 'claude-code/opus')?.choice, { provider: 'claude-code', model: 'opus' });
    assert.deepEqual(option(groups, 'custom/')?.choice, { provider: 'custom', model: undefined });
    assert.deepEqual(aiGroups({ models: grok.models, crew: [] })[0]?.options[0]?.choice, { provider: undefined, model: 'grok-4.7' });
});

test('the control shows what the agent runs on now', () => {

    const groups = aiGroups(mixed);

    assert.equal(aiOf({}, groups), AS_LEAD);
    assert.equal(aiOf({ provider: 'claude-code', model: 'fable' }, groups), 'claude-code/fable');
    // Without a model, or with one that is gone, it is the default of that AI.
    assert.equal(aiOf({ provider: 'claude-code' }, groups), 'claude-code/opus');
    assert.equal(aiOf({ provider: 'claude-code', model: 'gone' }, groups), 'claude-code/opus');
    assert.equal(aiOf({ provider: 'custom' }, groups), 'custom/');
    // Saved before agents had an AI of their own.
    assert.equal(aiOf({ model: 'grok-mini' }, groups), 'grok-build/grok-mini');
    assert.equal(aiOf({ model: 'opus' }, groups), AS_LEAD);
    // On the AI of the lead it runs on what the lead runs on, which can be another model than the default.
    assert.equal(aiOf({ provider: 'grok-build' }, groups), AS_LEAD);
    assert.equal(aiOf({ provider: 'grok-build', model: 'gone' }, groups), AS_LEAD);
    // Not connected any more.
    assert.equal(aiOf({ provider: 'openai', model: 'opus' }, groups), AS_LEAD);
    assert.equal(aiOf({ provider: 'custom' }, aiGroups({ models: [], provider: 'custom', crew: [own] })), AS_LEAD);
});

test('two AIs with the same model stay two options', () => {

    const same = { provider: 'openrouter' as const, name: 'OpenRouter', models: [model('x-ai/grok-4.7', 'Grok 4.7'), model('grok-4.7', 'Grok 4.7')] };

    const ids = aiGroups({ ...mixed, crew: [grok, same] }).flatMap(({ options }) => options.map(({ id }) => id));

    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every((id) => id.includes('/')));
});

test('an AI that was connected a moment ago can be chosen before its models are here', () => {

    const before = { models: grok.models, provider: grok.provider, crew: [grok] };

    const groups = aiGroups(before, connection({ 'claude-code': 'fine', codex: 'fine' }));

    // Codex cannot build in a team.
    assert.deepEqual(read(groups), [
        { heading: 'Grok Build', options: ['Grok 4.7', 'Grok Mini'] },
        { heading: 'Claude Code', options: ['Default model'] },
    ]);
    assert.equal(aiOf({ provider: 'claude-code' }, groups), 'claude-code/');
    assert.equal(aiOf({ provider: 'claude-code' }, aiGroups(mixed, connection({ 'claude-code': 'fine' }))), 'claude-code/opus');
});

test('an AI with a problem stays in the list, with a hint beside its name', () => {

    const headings = (...input: Parameters<typeof connection>) => aiGroups({ ...mixed, crew: [grok, claude] }, connection(...input)).map(({ heading }) => heading);

    assert.deepEqual(headings({ 'claude-code': 'fine' }), ['Grok Build', 'Claude Code']);
    assert.deepEqual(headings({ 'claude-code': 'not_signed_in' }), ['Grok Build', 'Claude Code (signed out)']);
    assert.deepEqual(headings({ 'claude-code': 'fine' }, 'rate_limited'), ['Grok Build (limit reached)', 'Claude Code']);
    // The person has not chosen an AI yet, and the one of the server works.
    assert.deepEqual(headings({ 'claude-code': 'fine' }, 'not_connected'), ['Grok Build', 'Claude Code']);
    assert.equal(aiGroups(mixed, connection({ 'claude-code': 'no_credit' }))[1]?.options.length, 2);

    // The status tells of any sign-in that failed. Whether it was this one, and how it stands otherwise, is up to the option of the tool.
    const failed = connection({ 'claude-code': 'fine' }, 'sign_in_failed');

    const headingsOf = (status: ConnectionStatus['options']) => aiGroups({ ...mixed, crew: [grok, claude] }, { ...failed, options: status }).map(({ heading }) => heading);

    assert.deepEqual(headingsOf(failed.options), ['Grok Build', 'Claude Code']);

    for (const code of ['sign_in_failed', 'not_signed_in'] as const) {

        const options = failed.options.map((one) => (one.id === 'grok-build' ? { ...one, problem: { code, title: 'Title', detail: '', steps: [] } } : one));

        assert.deepEqual(headingsOf(options), ['Grok Build (signed out)', 'Claude Code']);
    }
});

test('a team hears how many of its agents fit on the server at once', () => {

    const tool = (ai: TeamProvider): TeamProvider => ({ ...ai, program: true });

    const pace = (crew: readonly TeamProvider[], programs?: number) => paceOf({ crew, programs });

    const three = 'Up to three agents work at the same time.';

    const oneByOne = 'This server has room for one agent at a time, so they take turns.';

    assert.equal(pace([tool(grok), tool(claude)], 1), oneByOne);
    assert.equal(pace([tool(grok)], 1), oneByOne);
    assert.equal(pace([tool(grok), tool(claude)], 2), 'Up to two agents work at the same time.');
    assert.equal(pace([tool(grok), tool(claude)], 3), three);

    // Only programs need room, so an AI with a key is never held up.
    assert.equal(pace([grok, tool(claude)], 1), 'Up to three agents work at the same time, but only one of them on Claude Code.');
    assert.equal(
        pace([tool(grok), tool(claude), { provider: 'openai', name: 'OpenAI', models: [] }], 2),
        'Up to three agents work at the same time, but only two of them on Grok Build or Claude Code.',
    );
    assert.equal(pace([grok], 1), three);
    // A server that does not say.
    assert.equal(pace([tool(grok)]), three);
    assert.equal(pace([]), three);
});

test('a search finds a model by its name and by the name of its AI', () => {

    const { full } = option(aiGroups(mixed), 'claude-code/opus')!;

    for (const query of ['opus', 'OPUS code', 'claude 5.6', '']) assert.ok(hasWords(full, query), query);

    assert.ok(!hasWords(full, 'opus grok'));
});
