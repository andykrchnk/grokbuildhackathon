import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_SPECIALISTS, type ProviderId, type TeamAgent, type TeamProvider } from '@repo/types';

import { checkAgents, currentAgents, keepOffered, parseAgents, saveAgents, suggestAgent, useTeamSetup, withRole, type TeamOffers } from './team-setup.ts';

const frame: TeamAgent = { name: 'Frame', role: 'modeler' };

const connected = (provider: ProviderId, ...ids: string[]): TeamProvider => ({ provider, name: provider, models: ids.map((id) => ({ id, label: id, detail: '' })) });

const grok = connected('grok-build', 'grok-4.7', 'grok-4-mini');

const claude = connected('claude-code', 'opus', 'sonnet');

/** What the server says when the lead runs on the first of them. */
const offering = (lead: TeamProvider, ...others: TeamProvider[]): TeamOffers => ({ models: lead.models, provider: lead.provider, crew: [lead, ...others] });

test('what was kept is read back, and anything else counts as no team', () => {

    const agents: TeamAgent[] = [{ ...frame, note: 'Aluminum', model: 'grok-4.7' }];

    assert.deepEqual(parseAgents(JSON.stringify(agents)), agents);

    const mixed: TeamAgent[] = [{ ...frame, provider: 'claude-code', model: 'opus' }];

    assert.deepEqual(parseAgents(JSON.stringify(mixed)), mixed);

    for (const kept of [undefined, '', '{', '"Frame"', '[{"name":"Frame","role":"lead"}]', JSON.stringify([frame, frame])]) assert.deepEqual(parseAgents(kept), []);
});

test('every new agent brings a role the team does not have yet, and a name of its own', () => {

    const agents: TeamAgent[] = [];

    while (agents.length < MAX_SPECIALISTS) agents.push(suggestAgent(agents));

    assert.deepEqual(
        agents.map(({ name, role }) => name + ': ' + role),
        ['Builder: modeler', 'Reviewer: reviewer', 'Mechanic: mechanism', 'Tester: tester', 'Builder 2: modeler', 'Builder 3: modeler'],
    );
    assert.equal(checkAgents(agents).ok, true);
});

test('a suggested name follows the role, and one that the user wrote stays', () => {

    const builder = suggestAgent([]);

    assert.equal(withRole(builder, 'tester', []).name, 'Tester');
    assert.equal(withRole(builder, 'tester', [{ name: 'tester', role: 'tester' }]).name, 'Tester 2');
    assert.equal(withRole({ name: 'Builder 2', role: 'modeler' }, 'reviewer', [builder]).name, 'Reviewer');
    assert.equal(withRole(frame, 'reviewer', []).name, 'Frame');
    assert.equal(withRole({ name: '', role: 'modeler' }, 'reviewer', []).name, 'Reviewer');
});

test('each problem is told at the field it is about', () => {

    const check = checkAgents([
        { name: ' ', role: 'modeler' },
        { ...frame, note: 'x'.repeat(601) },
        { name: 'frame ', role: 'tester' },
        { name: 'lead', role: 'tester' },
        { name: 'The "big" one', role: 'tester' },
    ]);

    assert.equal(check.ok, false);
    assert.deepEqual(!check.ok && check.problems, [
        { name: 'Give this agent a name.' },
        { note: 'Use at most 600 characters.' },
        { name: 'Another agent has this name.' },
        { name: 'Another agent has this name.' },
        { name: 'Leave out quotation marks and line breaks.' },
    ]);
});

test('spaces around a name and an empty note are not kept', () => {

    assert.deepEqual(checkAgents([{ name: ' Frame ', role: 'modeler', note: '  ' }]), { ok: true, agents: [frame] });
});

test('the AI of an agent is kept with it', () => {

    const agents: TeamAgent[] = [
        { ...frame, provider: 'claude-code', model: 'opus' },
        { name: 'Critic', role: 'reviewer', provider: 'openai' },
    ];

    assert.deepEqual(checkAgents(agents), { ok: true, agents });
    assert.deepEqual(checkAgents([{ ...frame, provider: undefined, model: undefined }]), { ok: true, agents: [frame] });
    assert.equal(withRole(agents[0]!, 'tester', []).provider, 'claude-code');
});

test('an agent whose model is gone takes the one of the lead', () => {

    const offers = offering(grok);

    const kept: TeamAgent[] = [
        { ...frame, model: 'grok-4.7' },
        { name: 'Critic', role: 'reviewer' },
    ];

    // The same list, so nothing is written or drawn again.
    assert.equal(keepOffered(kept, offers), kept);
    assert.deepEqual(keepOffered([{ ...frame, model: 'opus', note: 'Aluminum' }], offers), [{ ...frame, note: 'Aluminum' }]);
});

test('a team from before agents had an AI of their own keeps running on the one of the lead', () => {

    const old: TeamAgent[] = [{ ...frame, model: 'grok-4.7' }];

    assert.equal(keepOffered(old, offering(grok, claude)), old);
    // A server from before it names no AI at all.
    assert.equal(keepOffered(old, { models: grok.models, crew: [] }), old);
    // Now the lead runs on another AI. The old choice never named its own, so nothing is guessed.
    assert.deepEqual(keepOffered(old, offering(claude, grok)), [frame]);
});

test('an agent on an AI of its own needs that one, not the one of the lead', () => {

    const agents: TeamAgent[] = [
        { ...frame, provider: 'claude-code', model: 'opus' },
        { name: 'Critic', role: 'reviewer', provider: 'claude-code' },
    ];

    assert.equal(keepOffered(agents, offering(grok, claude)), agents);
    // The model is gone, so it takes the default of its AI and never one of the lead's.
    assert.deepEqual(keepOffered(agents, offering(grok, connected('claude-code', 'sonnet'))), [{ ...frame, provider: 'claude-code' }, agents[1]]);
    // The AI is gone.
    assert.deepEqual(keepOffered(agents, offering(grok)), [frame, { name: 'Critic', role: 'reviewer' }]);
});

test('an agent pinned to the AI in use stays on it when the lead changes to another one', () => {

    const pinned: TeamAgent[] = [{ ...frame, provider: 'grok-build', model: 'grok-4.7' }];

    for (const offers of [offering(grok), offering(grok, claude), offering(claude, grok)]) assert.equal(keepOffered(pinned, offers), pinned);
});

test('an AI that is not connected is left out of a run but kept for when it is back', () => {

    const chosen: TeamAgent[] = [
        { ...frame, model: 'grok-4.7' },
        { name: 'Critic', role: 'reviewer', provider: 'claude-code', model: 'opus' },
    ];

    const critic: TeamAgent = { name: 'Critic', role: 'reviewer' };

    const offer = (offers: TeamOffers) => useTeamSetup.setState({ offers });

    saveAgents(chosen);
    // Before the server has answered nothing is taken away.
    assert.deepEqual(currentAgents(), chosen);

    offer(offering(grok));
    assert.deepEqual(currentAgents(), [chosen[0], critic]);

    offer({ models: [], crew: [] });
    assert.deepEqual(currentAgents(), [frame, critic]);

    assert.deepEqual(useTeamSetup.getState().agents, chosen);

    offer(offering(grok, claude));
    assert.deepEqual(currentAgents(), chosen);
});
