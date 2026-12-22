import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { TeamMember } from '@repo/types';

import { beatsOf, curve, flightsSince, linksOf, pairKey, placeCounts, placeMembers } from './map.ts';

import type { Note } from './notes.ts';

const member = (name: string, extra: Partial<TeamMember> = {}): TeamMember => ({
    name,
    role: name === 'Lead' ? 'lead' : 'modeler',
    task: '',
    status: 'working',
    parts: [],
    focus: [],
    ...extra,
});

let count = 0;

const note = (from: string, to?: string): Note => ({ id: 'n' + ++count, at: '2026-12-22T10:00:00.000Z', from, text: 'text', ...(to ? { to } : {}) });

const team = [member('Lead'), member('Wheels'), member('Mast'), member('Review')];

test('every team fills the box, stays in it and keeps its members apart', () => {

    // The map of a phone and of the open conversation, with the chips of that width.
    for (const width of [290, 352])
        for (let size = 2; size <= 7; size++) {

            const chip = Math.min(128, Math.floor(width * (size > 6 ? 0.3 : 0.37)));

            const box = { width: width - chip, height: 180 };

            const names = Array.from({ length: size }, (_, index) => 'm' + index);

            const spots = [...placeMembers(names, box).values()];

            assert.equal(spots.length, size);
            assert.ok(spots.every(({ x, y }) => x >= -0.01 && x <= box.width + 0.01 && y >= -0.01 && y <= box.height + 0.01));

            for (const [index, a] of spots.entries())
                for (const b of spots.slice(index + 1))
                    assert.ok(Math.abs(a.x - b.x) >= chip || Math.abs(a.y - b.y) >= 30, [width, size].join(' ') + ': ' + JSON.stringify([a, b]));
        }
});

test('lines join the lead with everyone, and others once they write or wait', () => {

    const links = linksOf(
        [...team.slice(0, 3), member('Review', { status: 'waiting', waitingFor: 'Mast' })],
        [note('Wheels', 'Mast'), note('Mast', 'Wheels'), note('Lead'), note('Mast', 'Gone')],
    );

    assert.deepEqual(
        links.map(({ ends, count, open }) => [...ends, count, open]),
        [
            ['Lead', 'Wheels', 0, false],
            ['Lead', 'Mast', 0, false],
            ['Lead', 'Review', 0, false],
            ['Wheels', 'Mast', 2, false],
            ['Mast', 'Review', 0, true],
        ],
    );
    assert.equal(pairKey('b', 'a'), pairKey('a', 'b'));
});

test('counts stand off the crossing of two lines, and only on lines with notes', () => {

    const spots = placeMembers(['Lead', 'a', 'b', 'c'], { width: 280, height: 180 });

    const center = { x: 140, y: 90 };

    const counts = placeCounts([
        { key: 'up', count: 2, ...curve(spots.get('Lead')!, spots.get('b')!, center) },
        { key: 'across', count: 1, ...curve(spots.get('a')!, spots.get('c')!, center) },
        { key: 'side', count: 0, ...curve(spots.get('Lead')!, spots.get('a')!, center) },
    ]);

    assert.deepEqual([...counts.keys()], ['up', 'across']);

    for (const { x, y } of counts.values()) assert.ok(Math.hypot(x - center.x, y - center.y) >= 24);
});

test('the exchange plays as tasks, notes and the reports of those who finished', () => {

    const beats = beatsOf([member('Lead', { status: 'done' }), member('Wheels', { status: 'done' }), member('Mast', { status: 'failed' })], [note('Wheels', 'Mast'), note('Lead')]);

    assert.deepEqual(
        beats.map(({ kind, flights }) => [kind, flights.map(({ from, to }) => from + '>' + to).join(' ')]),
        [
            ['tasks', 'Lead>Wheels Lead>Mast'],
            ['note', 'Wheels>Mast'],
            ['note', 'Lead>Wheels Lead>Mast'],
            ['reports', 'Wheels>Lead'],
        ],
    );
});

test('only what is new since the last look moves', () => {

    const first = note('Wheels', 'Mast');

    const before = { team: team.slice(0, 3), notes: [first] };

    assert.deepEqual(flightsSince(before, before.team, before.notes), []);
    assert.deepEqual(flightsSince(before, [team[0]!, member('Wheels', { status: 'done' }), team[2]!, team[3]!], [first, note('Mast', 'Wheels')]), [
        { from: 'Lead', to: 'Review' },
        { from: 'Mast', to: 'Wheels' },
        { from: 'Wheels', to: 'Lead' },
    ]);
});
