import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_SPECIALISTS, type TeamAgent } from '@repo/types';

import { checkAgents, currentAgents, keepOffered, parseAgents, saveAgents, suggestAgent, useTeamSetup, withRole } from './team-setup.ts';

const frame: TeamAgent = { name: 'Frame', role: 'modeler' };

test('what was kept is read back, and anything else counts as no team', () => {

    const agents: TeamAgent[] = [{ ...frame, note: 'Aluminum', model: 'grok-4.7' }];

    assert.deepEqual(parseAgents(JSON.stringify(agents)), agents);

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

test('an agent whose model is gone takes the one of the lead', () => {

    const models = [{ id: 'grok-4.7', label: 'Grok 4.7', detail: '' }];

    const kept: TeamAgent[] = [
        { ...frame, model: 'grok-4.7' },
        { name: 'Critic', role: 'reviewer' },
    ];

    // The same list, so nothing is written or drawn again.
    assert.equal(keepOffered(kept, models), kept);
    assert.deepEqual(keepOffered([{ ...frame, model: 'opus', note: 'Aluminum' }], models), [{ ...frame, note: 'Aluminum' }]);
});

test('a model of another provider is left out of a run but kept for when that provider is back', () => {

    const chosen: TeamAgent[] = [{ ...frame, model: 'grok-4.7' }];

    const offer = (...ids: string[]) => useTeamSetup.setState({ models: ids.map((id) => ({ id, label: id, detail: '' })) });

    saveAgents(chosen);
    // Before the models are known nothing is taken away.
    assert.deepEqual(currentAgents(), chosen);

    for (const ids of [['opus'], []]) {

        offer(...ids);
        assert.deepEqual(currentAgents(), [frame]);
    }

    offer('grok-4.7');
    assert.deepEqual(currentAgents(), chosen);
});
