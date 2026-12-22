import { test } from 'node:test';
import assert from 'node:assert/strict';

import { $$cad, $$cadReference, $$measure, recipes, type Recipe } from './index.ts';
import { apiGroups, readApi } from './reference.ts';
import { source } from './testing.ts';

process.env.CAD_RUNTIME ??= 'process';

const LIMIT = 6000;

/** The keys of the final return statement. */
function returned({ code }: Recipe) {

    const map = /return \{([^{}]*)\};\s*\}\s*$/.exec(code)?.[1] ?? '';

    return map.split(/,(?![^()]*\))/).map((entry) => entry.split(':')[0].trim());
}

test('every recipe compiles to solid parts, and parts that belong together fit', { timeout: 120_000 }, async () => {

    const runtime = $$cad.initialize();

    const designs = new Map(
        await Promise.all(
            recipes.map(async (recipe) => {

                const design = await $$cad
                    .compileDesign(runtime, source(recipe.code.trim(), returned(recipe)))
                    .catch((error: Error) => assert.fail(recipe.name + ': ' + error.message));

                return [recipe.name, design] as const;
            }),
        ),
    );

    for (const [name, { parts }] of designs) for (const { id, mesh } of parts) assert.ok(mesh.triangles.length > 11, name + ' ' + id);

    const gaps = (name: string) => $$measure.clearances(designs.get(name)!, { limitMm: 5 }).map(({ overlap, distanceMm }) => (overlap ? 'overlap' : distanceMm.toFixed(1)));

    assert.deepEqual(gaps('Hinge with pin and bore'), ['0.2']);
    assert.deepEqual(gaps('Clevis and tongue'), ['0.2']);
    assert.deepEqual(gaps('Hollow enclosure with a lid'), ['0.0']);
    assert.deepEqual(gaps('Wheel with rim, spokes and tyre'), ['0.0']);
    assert.ok(!gaps('Ball bearing').includes('overlap'));
});

test('a mechanical feature leads to its tested recipe', () => {

    const expected = {
        'compression spring': 'Compression spring',
        'spur gear': 'Spur gear',
        'rack and pinion': 'Gear rack',
        hinge: 'Hinge with pin and bore',
        'hollow box with lid': 'Hollow enclosure with a lid',
        'bolt circle': 'Bolt circle and circular pattern',
        'wheel tire': 'Wheel with rim, spokes and tyre',
        'M8 bolt': 'Hex bolt and nut with cosmetic thread',
        fork: 'Clevis and tongue',
        honeycomb: 'Lattice and lightening holes',
        'mirrored part': 'Mirrored left and right parts',
        'round the edges of a box': 'Fillet and chamfer selected edges',
    };

    for (const [query, name] of Object.entries(expected)) {

        const answer = $$cadReference.search(query);

        assert.equal(/^## (.*)$/m.exec(answer)?.[1], name, query);
        assert.match(answer, /export function design\(\)/);
    }
});

test('a function name leads to its signature, members with their class', () => {

    assert.match($$cadReference.search('sketchOnPlane'), /^Signatures.*\nDrawing\.sketchOnPlane\(/);
    assert.match($$cadReference.search('makeCylinder'), /^Signatures.*\nmakeCylinder\(radius: number, height: number/);
    assert.match($$cadReference.search('fillet'), /Shape3D\.fillet\(/);
    assert.match($$cadReference.search('edge finder'), /EdgeFinder\.inDirection\(/);
    assert.match($$cadReference.search('drawText'), /no font file/);
});

test('a word every object knows is an ordinary word', () => {

    for (const query of ['loftWith several sections Plane constructor', 'toString', '__proto__ hasOwnProperty']) assert.ok($$cadReference.search(query).length > 0);
});

test('empty and unknown queries list what can be searched', () => {

    for (const query of ['', '   ', 'xyzzy', '???']) {

        const answer = $$cadReference.search(query);

        for (const { name } of recipes) assert.ok(answer.includes(name), name);

        for (const { name } of apiGroups) assert.ok(answer.includes(name), name);
    }

    assert.match($$cadReference.search('xyzzy'), /^Nothing matches "xyzzy"/);

    const known = new Set(readApi().map(({ name }) => name));

    for (const { members } of apiGroups) for (const member of members) assert.ok(known.has(member), member);
});

test('answers stay within their budget', () => {

    const queries = [
        ...recipes.map(({ name, keywords }) => name + ' ' + keywords),
        ...readApi().map(({ name }) => name),
        'draw arc line spline edge face plane sketch',
        'x'.repeat(10_000),
    ];

    for (const query of queries) assert.ok($$cadReference.search(query).length <= LIMIT, query);
});
