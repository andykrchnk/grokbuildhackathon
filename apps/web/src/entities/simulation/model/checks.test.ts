import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Objective } from '@repo/types';

import { groupChecks, isSameCheck } from './checks.ts';

const target = (metric: string): Objective => ({ id: metric, metric, operator: 'atLeast', target: 1, unit: 'mm' });

const read = (...input: Parameters<typeof groupChecks>) => groupChecks(...input).map(({ about, objectives }) => [about, objectives.map(({ metric }) => metric)]);

const objectives = ['partCount', 'width', 'turns', 'height', 'cycles'].map(target);

test('targets stand under the part they measure, then under the one that drives it and the whole design', () => {

    const names = new Map([
        ['drum', 'Stone drum'],
        ['crank', 'Crank handle'],
    ]);

    assert.deepEqual(read(objectives, { part: 'drum', driver: 'crank' }, names), [
        ['Stone drum', ['width', 'height', 'cycles']],
        ['Crank handle', ['turns']],
        ['Whole design', ['partCount']],
    ]);
});

test('before the model is there a part is named by its ID', () => {

    assert.deepEqual(read([target('width')], { part: 'crank-handle_left', driver: null }, new Map()), [['Crank handle left', ['width']]]);
});

test('a value is compared with the previous design only where both measured the same thing', () => {

    const drum = { part: 'drum', driver: 'crank' };

    const wheel = { part: 'wheel', driver: 'crank' };

    assert.deepEqual(
        ['width', 'turns', 'partCount'].map((metric) => [isSameCheck(metric, drum, drum), isSameCheck(metric, wheel, drum)]),
        [
            [true, false],
            [true, true],
            [true, true],
        ],
    );
    assert.equal(isSameCheck('turns', drum, { part: 'drum', driver: null }), false);
    // The targets of a drive have no part.
    assert.equal(isSameCheck('platformTravel'), true);
});

test('every target stays on show, also one of an unknown kind or without a part to name', () => {

    const all = [...objectives, target('platformTravel')];

    assert.deepEqual(read(all, undefined, new Map()), [[undefined, all.map(({ metric }) => metric)]]);

    for (const driver of [null, 'drum', 'crank'])
        assert.deepEqual(
            read(all, { part: 'drum', driver }, new Map([['crank', 'Drum']]))
                .flatMap(([, metrics]) => metrics)
                .sort(),
            all.map(({ metric }) => metric).sort(),
        );
});
