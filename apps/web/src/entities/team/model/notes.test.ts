import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ActivityEntry, TeamMember } from '@repo/types';

import { answersDue, clockTime, groupNotes, notesOf, summarizeTeam, waitsFor } from './notes.ts';

const start = Date.parse('2026-12-22T10:00:00.000Z');

let count = 0;

/** One log entry; no writer means the lead, no reader means everyone. */
const note = (seconds: number, actor?: string, to?: string, text = 'text'): ActivityEntry => ({
    id: 'note-' + ++count,
    at: new Date(start + seconds * 1000).toISOString(),
    kind: 'note',
    text,
    ...(actor ? { actor } : {}),
    ...(to ? { to } : {}),
});

const member = (name: string, status: TeamMember['status'], extra: Partial<TeamMember> = {}): TeamMember => ({
    name,
    role: 'modeler',
    task: '',
    status,
    parts: [],
    focus: [],
    ...extra,
});

test('only notes are conversation, and the lead signs the ones without a writer', () => {

    const notes = notesOf([{ ...note(0, 'Frame'), kind: 'tool' }, note(1), note(2, 'Frame', 'Lead')]);

    assert.deepEqual(
        notes.map(({ from, to }) => [from, to]),
        [
            ['Lead', undefined],
            ['Frame', 'Lead'],
        ],
    );
});

test('notes in a row to the same reader share a heading until a pause', () => {

    const groups = groupNotes(notesOf([note(0, 'Frame', 'Gears'), note(20, 'Frame', 'Gears'), note(400, 'Frame', 'Gears'), note(401, 'Frame')]));

    assert.deepEqual(
        groups.map((group) => group.notes.length),
        [2, 1, 1],
    );
});

test('an answer quotes its question only when something came in between', () => {

    const log = [
        note(0, 'Frame', 'Gears', 'Bore?'),
        note(5, 'Gears', 'Frame', '8 mm'),
        note(9, 'Tester', 'Gears', 'Ratio?'),
        note(12, 'Frame'),
        note(15, 'Gears', 'Tester', '3:1'),
    ];

    const groups = groupNotes(notesOf(log));

    assert.deepEqual(
        groups.map((group) => group.quote?.text),
        [undefined, undefined, undefined, undefined, 'Ratio?'],
    );
});

test('a question is answered once', () => {

    const notes = notesOf([note(0, 'Frame', 'Gears', 'Bore?'), note(5, 'Gears', 'Frame', '8 mm'), note(9, 'Gears', 'Frame', 'Also, the key is 3 mm')]);

    assert.equal(notes[1]?.answers?.text, 'Bore?');
    assert.equal(notes[2]?.answers, undefined);
});

test('the team says who waits for whom; older replies leave it to the notes', () => {

    const notes = notesOf([note(0, 'Frame', 'Gears')]);

    assert.equal(waitsFor(member('Frame', 'waiting', { waitingFor: 'Tester' }), notes), 'Tester');
    assert.equal(waitsFor(member('Frame', 'waiting'), notes), 'Gears');
    assert.equal(waitsFor(member('Frame', 'working', { waitingFor: 'Tester' }), notes), undefined);
    assert.equal(waitsFor(member('Frame', 'waiting'), notesOf([note(0, 'Frame', 'Gears'), note(1, 'Gears', 'Frame')])), undefined);
    assert.equal(waitsFor(member('Frame', 'waiting'), []), undefined);
});

test('each member that owes an answer is named once', () => {

    const team = [member('Gears', 'working'), member('Frame', 'waiting', { waitingFor: 'Gears' }), member('Tester', 'waiting', { waitingFor: 'Gears' })];

    assert.deepEqual(answersDue(team, []), ['Gears']);
});

test('the summary counts a running team and only names trouble afterwards', () => {

    const team = [member('A', 'working'), member('B', 'working'), member('C', 'waiting'), member('D', 'failed')];

    assert.equal(summarizeTeam(team, true), '2 working, 1 waiting, 1 failed');
    assert.equal(summarizeTeam(team, false), '1 failed');
    assert.equal(summarizeTeam([member('A', 'done')], false), '');
});

test('times count from the start of the run', () => {

    const at = (seconds: number) => clockTime(new Date(start + seconds * 1000).toISOString(), new Date(start).toISOString());

    assert.deepEqual([at(0), at(65), at(3700), at(-5)], ['0:00', '1:05', '1:01:40', '0:00']);
});
