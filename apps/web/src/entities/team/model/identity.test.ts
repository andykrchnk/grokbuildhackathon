import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { TeamMember } from '@repo/types';

import { identify, memberInkShade, memberShade, runsOnLine } from './identity.ts';

const member = (name: string, role: TeamMember['role']): TeamMember => ({ name, role, task: '', status: 'working', parts: [], focus: [] });

const channels = (hex: string) =>
    [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [
        number,
        number,
        number,
    ];

function contrast(a: string, b: string) {

    const [light, dark] = [a, b]
        .map(channels)
        .map(([r, g, blue]) => 0.2126 * r + 0.7152 * g + 0.0722 * blue)
        .sort((x, y) => y - x) as [number, number];

    return (light + 0.05) / (dark + 0.05);
}

/** Distance in OKLab, times 100: under about 10 two marks start to look alike. */
function distance(a: string, b: string) {

    const [first, second] = [a, b].map((hex) => {

        const [r, g, blue] = channels(hex);

        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * blue);

        const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * blue);

        const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * blue);

        return [
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ];
    }) as [number[], number[]];

    return 100 * Math.hypot(...first.map((value, index) => value - second[index]!));
}

test('a member keeps its place, and a note without a writer is the lead', () => {

    const who = identify([member('Lead', 'lead'), member('Frame', 'modeler'), member('Checker', 'reviewer')]);

    assert.deepEqual(who(), { name: 'Lead', role: 'lead', position: 0 });
    assert.equal(who('Frame').position, 1);
    assert.equal(who('Checker').position, 2);
    assert.equal(who('Nobody').position, -1);
});

test('the place does not depend on where the lead stands in the list', () => {

    const who = identify([member('Frame', 'modeler'), member('Lead', 'lead'), member('Checker', 'reviewer')]);

    assert.deepEqual([who('Lead').position, who('Frame').position, who('Checker').position], [0, 1, 2]);
});

test('a member of a mixed team says what it runs on, and one of any other team says nothing', () => {

    assert.equal(runsOnLine({ runsOn: { name: 'Claude Code', model: 'Opus 5.6' } }), 'Runs on Claude Code, Opus 5.6');
    assert.equal(runsOnLine({ runsOn: { name: 'Grok Build' } }), 'Runs on Grok Build');
    assert.equal(runsOnLine(member('Frame', 'modeler')), undefined);
});

const themes = [
    { theme: 'light', panel: '#ffffff', stage: '#eceef1' },
    { theme: 'dark', panel: '#1c1d21', stage: '#0b0c0e' },
] as const;

for (const { theme, panel, stage } of themes)
    test('member colors are legible and tell members apart in the ' + theme + ' theme', () => {

        const shades = [0, 1, 2, 3, 4, 5, 6].map((position) => memberShade(position)[theme]);

        for (const [index, shade] of shades.entries()) {

            assert.ok(contrast(shade, memberInkShade[theme]) >= 4.5, shade + ' under its ink');
            assert.ok(contrast(shade, panel) >= 3, shade + ' on the panel');
            assert.ok(contrast(shade, stage) >= 3, shade + ' on the canvas');
            assert.ok(distance(shade, '#337aff') >= 14, shade + ' next to the selection blue');

            for (const other of shades.slice(index + 1)) assert.ok(distance(shade, other) >= 11, shade + ' next to ' + other);
        }
    });
