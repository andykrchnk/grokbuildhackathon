import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StressReport, StressRun, StressTest } from '@repo/types';

import { createStressMemory } from './memory.ts';
import { freeName, missingFrom, newestTest, sameRules, setupOf, tellingTest, withReport } from './tests.ts';

const setup: StressTest = {
    id: 'shelf',
    name: 'Shelf',
    partId: 'arm',
    requiredSafety: 2,
    holds: [{ id: 'hold-1', on: [{ x: 0, y: 5, z: 5 }], kind: 'fixed' }],
    loads: [{ id: 'load-1', kind: 'force', on: [{ x: 100, y: 5, z: 5 }], force: { x: 0, y: -100, z: 0 } }],
};

const saved = (id: string, partId: string, minute: number) =>
    ({ ...setup, id, partId, figures: {}, fingerprint: 'a', testedAt: `2026-12-22T10:0${minute}:00.000Z`, author: 'user', stale: false }) as unknown as StressReport;

test('the test that ran last comes first, not the one that was added last', () => {

    const tests = [saved('a', 'arm', 5), saved('b', 'arm', 2), saved('c', 'base', 7)];

    assert.equal(newestTest(tests, 'arm')?.id, 'a');
    assert.equal(newestTest(tests)?.id, 'c');
    assert.equal(newestTest(tests, 'lid'), undefined);
    assert.deepEqual(
        withReport(tests, saved('b', 'arm', 9)).map(({ id, testedAt }) => id + testedAt.slice(14, 16)),
        ['a05', 'b09', 'c07'],
    );
    assert.equal(withReport(tests, saved('d', 'arm', 9)).length, 4);
});

test('a part is summed up by a test that failed, or by its newest', () => {

    const measured = (id: string, minute: number, safety: number, stale = false) =>
        ({ ...saved(id, 'arm', minute), stale, figures: { strength: { youngGPa: 205 }, peakMPa: 1, safety, deflectionMm: 0, sizeMm: 100, doubts: [] } }) as unknown as StressReport;

    assert.equal(tellingTest([measured('a', 1, 5), measured('b', 2, 6)], 'arm')?.id, 'b');
    assert.equal(tellingTest([measured('a', 1, 1.5), measured('b', 2, 6)], 'arm')?.id, 'a');
    assert.equal(tellingTest([measured('a', 1, 1.5, true), measured('b', 2, 6)], 'arm')?.id, 'b');
    assert.equal(tellingTest([measured('a', 1, 1.5)], 'lid'), undefined);
});

test('a saved test gives back exactly its setup', () => {

    assert.deepEqual(setupOf({ ...saved('shelf', 'arm', 1) }), setup);
});

test('a new test gets a name of its own', () => {

    assert.equal(freeName('Everyday load', []), 'Everyday load');
    assert.equal(freeName('Everyday load', ['Everyday load', 'Everyday load 2']), 'Everyday load 3');
});

test('names and limits are rules, loads are not', () => {

    assert.equal(sameRules(setup, { ...setup, loads: [] }), true);
    assert.equal(sameRules(setup, { ...setup, maxDeflectionMm: 1 }), false);
});

test('what is missing is said as a next step', () => {

    assert.equal(missingFrom(setup, 'Unobtainium'), 'Pick a material first');
    assert.equal(missingFrom({ ...setup, grade: 'abs' }, 'Unobtainium'), undefined);
    assert.equal(missingFrom({ ...setup, holds: [] }, 'Steel'), 'Add a hold first');
    assert.equal(missingFrom({ ...setup, loads: [] }, 'Steel'), 'Add a load first');
    assert.equal(missingFrom({ ...setup, loads: [], gravity: { x: 0, y: -9.81, z: 0 } }, 'Steel'), undefined);
});

test('a picture is remembered until the test runs again, and only the last ones', () => {

    const memory = createStressMemory();

    const run = (id: string, minute: number) => ({ report: saved(id, 'arm', minute), field: {} }) as unknown as StressRun;

    memory.keepPicture('e', run('a', 1));
    assert.ok(memory.picture('e', saved('a', 'arm', 1)));
    assert.equal(memory.picture('e', { ...saved('a', 'arm', 1), stale: true })?.report.stale, true);
    assert.equal(memory.picture('e', saved('a', 'arm', 2)), null);
    assert.equal(memory.picture('other', saved('a', 'arm', 1)), null);

    for (let i = 0; i < 8; i++) memory.keepPicture('e', run('t' + i, 1));
    assert.equal(memory.picture('e', saved('a', 'arm', 1)), null);
    assert.ok(memory.picture('e', saved('t0', 'arm', 1)));
});

test('changed setups are remembered one by one, whichever part or test comes on screen in between', () => {

    const memory = createStressMemory();

    const other = { ...setup, id: 'books' };

    memory.keepDraft('e', setup);
    memory.keepDraft('e', other);
    memory.keepDraft('e', { ...setup, id: 'lid', partId: 'lid' });
    memory.keepDraft('another', { ...setup, id: 'far' });
    assert.equal(memory.draft('e', 'shelf'), setup);
    assert.deepEqual(memory.draftsOf('e', 'arm'), [setup, other]);

    memory.dropDraft('e', 'shelf');
    assert.deepEqual(memory.draftsOf('e', 'arm'), [other]);
    memory.forget('e', 'books');
    assert.deepEqual(memory.draftsOf('e', 'arm'), []);
});
