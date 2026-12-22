import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FinishZod, materialPresets, presetMaterial } from '@repo/types';

import { describeLook, finishChoices, type Substance } from './look.ts';

test('free names read as the material they mean', () => {

    const names: [string, Substance, string][] = [
        ['Aluminium 6061-T6', 'metal', 'machined'],
        ['Spring steel', 'metal', 'satin'],
        ['Carbon steel', 'metal', 'satin'],
        ['Stainless steel 304', 'metal', 'brushed'],
        ['Cast iron', 'metal', 'cast'],
        ['Cast aluminium', 'metal', 'cast'],
        ['Powder coated steel', 'metal', 'painted'],
        ['Anodised aluminum', 'metal', 'anodized'],
        ['Chrome', 'metal', 'polished'],
        ['TPU 95A', 'rubber', 'matte'],
        ['Polyurethane', 'rubber', 'matte'],
        ['PETG', 'plastic', 'layered'],
        ['Silver PLA', 'plastic', 'layered'],
        ['3D printed resin', 'plastic', 'layered'],
        ['Glass filled nylon', 'plastic', 'textured'],
        ['PA6-CF', 'plastic', 'textured'],
        ['Polycarbonate', 'glass', 'clear'],
        ['Acrylic', 'glass', 'clear'],
        ['Frosted glass', 'glass', 'satin'],
        ['Carbon fiber', 'carbon', 'woven'],
        ['Fiberglass', 'carbon', 'woven'],
        ['Walnut', 'wood', 'grain'],
        ['Birch plywood', 'wood', 'grain'],
        ['Reinforced concrete', 'mineral', 'cast'],
        ['Oceľ', 'metal', 'satin'],
        ['Hliník', 'metal', 'machined'],
        ['Drevo', 'wood', 'grain'],
        ['Unobtainium', 'plastic', 'satin'],
    ];

    for (const [name, substance, finish] of names) {

        const look = describeLook({ name });

        assert.deepEqual([name, look.substance, look.finish], [name, substance, finish]);
    }
});

test('the own finish and color of a material win over its name', () => {

    const look = describeLook({ name: 'Powder coated steel', color: '#C8442E', finish: 'brushed' });

    assert.equal(look.finish, 'brushed');
    assert.equal(look.pattern, 'brushed');
    assert.equal(look.color, '#c8442e');
    assert.equal(look.metalness, 1);
    assert.equal(describeLook({ name: 'Steel', finish: 'painted' }).metalness, 0);
});

test('presets keep their color and no two of them look alike', () => {

    const looks = materialPresets.map(({ id }) => {

        const material = presetMaterial(id);

        const look = describeLook(material);

        assert.equal(look.color, material.color?.toLowerCase());

        return JSON.stringify(look);
    });

    assert.equal(new Set(looks).size, materialPresets.length);
});

test('every finish draws on every material within physical limits', () => {

    for (const name of ['Steel', 'ABS', 'Rubber', 'Oak', 'Carbon fibre', 'Glass', 'Concrete', 'Ceramic', 'Leather', 'Foam']) {

        for (const finish of FinishZod.options) {

            const look = describeLook({ name, finish });

            for (const value of [look.metalness, look.roughness, look.anisotropy, look.clearcoat, look.clearcoatRoughness, look.opacity]) {

                assert.ok(value >= 0 && value <= 1, [name, finish, value].join(' '));
            }

            assert.equal(look.finish, finish);
            assert.ok(finishChoices(look).includes(finish));
        }
    }

    // Only what lets light through is see-through.
    assert.equal(describeLook({ name: 'Steel', finish: 'clear' }).opacity, 1);
    assert.ok(describeLook({ name: 'ABS', finish: 'clear' }).opacity < 1);
});

test('neighbours of an unknown material stay apart', () => {

    assert.notEqual(describeLook({ name: 'Custom' }, 0).color, describeLook({ name: 'Custom' }, 1).color);
});
