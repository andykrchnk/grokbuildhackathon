import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DesignFormatError } from '@repo/types';

import { $$render } from './index.ts';
import { at, box, cpuMs, joined, model, readPNG, tube, type Picture } from './testing.ts';

type Channel = 'r' | 'g' | 'b';

const RED = '#ff0000',
    GREEN = '#00ff00',
    BLUE = '#0000ff';

/** Centre and size of the pixels that one pure colour dominates, within a cell. */
function find({ width, rgb }: Picture, channel: Channel, x0 = 0, y0 = 0, cell = 512) {

    const k = 'rgb'.indexOf(channel);

    let count = 0,
        sumX = 0,
        sumY = 0;

    // Skip the title and the axes below, which have colours of their own.
    for (let y = y0 + 40; y < y0 + cell - 80; y++)
        for (let x = x0; x < x0 + cell; x++) {

            const o = (y * width + x) * 3;

            const others = Math.max(rgb[o + ((k + 1) % 3)], rgb[o + ((k + 2) % 3)]);

            if (rgb[o + k] < 90 || others > rgb[o + k] * 0.55) continue;
            count++;
            sumX += x - x0;
            sumY += y - y0;
        }

    return { count, x: sumX / count, y: sumY / count };
}

const cube = box([-4, -4, -4], [4, 4, 4]);

// One marker per axis: red towards +X, green towards +Y, blue towards +Z.
const markers = model({
    x: { mesh: cube, transform: at(20), color: RED },
    y: { mesh: cube, transform: at(0, 20), color: GREEN },
    z: { mesh: cube, transform: at(0, 0, 20), color: BLUE },
    zero: { mesh: cube, color: '#999999' },
});

test('a sheet is a PNG with a legend and leaves the model alone', () => {

    const before = JSON.stringify(markers);

    const sheet = $$render.toPNG(markers);

    assert.deepEqual([...sheet.png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.deepEqual([sheet.width, sheet.height], [1024, 512]);
    assert.equal(readPNG(sheet.png).rgb.length, 1024 * 512 * 3);
    assert.ok(sheet.png.length < 200_000);
    assert.deepEqual(
        sheet.legend.map(({ partId }) => partId),
        ['x', 'y', 'z', 'zero'],
    );
    assert.ok(sheet.legend.every(({ color }) => /^#[\da-f]{6}$/.test(color)));
    assert.equal(new Set($$render.toPNG(markers, { colors: 'parts' }).legend.map(({ color }) => color)).size, 4);
    assert.equal(JSON.stringify(markers), before);
});

test('every view looks from the side its name says', () => {

    // Where +X, +Y and +Z point on the picture: right and up, or null along the line of sight.
    const expected = {
        front: { r: [1, 0], g: [0, 1], b: null },
        back: { r: [-1, 0], g: [0, 1], b: null },
        right: { r: null, g: [0, 1], b: [-1, 0] },
        left: { r: null, g: [0, 1], b: [1, 0] },
        top: { r: [1, 0], g: null, b: [0, -1] },
        bottom: { r: [1, 0], g: null, b: [0, 1] },
    } as const;

    for (const [view, axes] of Object.entries(expected)) {

        const picture = readPNG($$render.toPNG(markers, { views: [view as keyof typeof expected, 'iso'] }).png);

        const [horizontal, vertical] = [Object.entries(axes).find(([, d]) => d?.[0]), Object.entries(axes).find(([, d]) => d?.[1])];

        const side = find(picture, horizontal![0] as Channel),
            up = find(picture, vertical![0] as Channel);

        assert.ok(side.count > 100 && up.count > 100, view);
        assert.equal(Math.sign(side.x - up.x), horizontal![1]![0], view + ' horizontal');
        assert.equal(Math.sign(side.y - up.y), vertical![1]![1], view + ' vertical');
    }

    // Isometric: x to the right, y up, z towards the viewer on the left.
    const iso = readPNG($$render.toPNG(markers, { views: ['front', 'iso'] }).png);

    const [x, y, z] = (['r', 'g', 'b'] as const).map((channel) => find(iso, channel, 512));

    assert.ok(z.x < y.x && y.x < x.x && y.y < x.y && y.y < z.y);
});

test('rotations and mirrored parts keep their outside facing out', () => {

    const wedge = box([0, 0, 0], [10, 20, 30]);

    const turned = readPNG($$render.toPNG(model({ a: { mesh: wedge, transform: at(0, 0, 0, [0, 1, 0], 180) } }), { views: ['front', 'iso'] }).png),
        straight = readPNG($$render.toPNG(model({ a: { mesh: wedge } }), { views: ['back', 'iso'] }).png);

    let different = 0;

    for (let y = 40; y < 430; y++) for (let x = 0; x < 512; x++) if (Math.abs(turned.rgb[(y * 1024 + x) * 3] - straight.rgb[(y * 1024 + x) * 3]) > 8) different++;

    assert.ok(different < 60, different + ' pixels differ');

    // The same box wound inside out is cut open the same way.
    const inverted = { vertices: wedge.vertices, triangles: wedge.triangles.map(([a, b, c]): [number, number, number] => [a, c, b]) };

    const section = { axis: 'z', atMm: 15 } as const;

    assert.deepEqual($$render.toPNG(model({ a: { mesh: inverted } }), { section }).png, $$render.toPNG(model({ a: { mesh: wedge } }), { section }).png);
});

test('a section opens the model and marks overlapping material', () => {

    // A blue core inside a red shell shows only when the shell is cut.
    const nested = model({ shell: { mesh: tube(10, 14, 40), color: RED }, core: { mesh: tube(0, 6, 30), color: BLUE } });

    const closed = readPNG($$render.toPNG(nested, { views: ['right', 'iso'] }).png),
        open = readPNG($$render.toPNG(nested, { section: { axis: 'x', atMm: 0 } }).png);

    assert.equal(find(closed, 'b').count, 0);
    assert.ok(find(open, 'b').count > 5000);
    assert.throws(() => $$render.toPNG(nested, { section: { axis: 'x', atMm: -50 } }), /x = -50 mm leaves nothing to show/);

    const clash = model({ a: { mesh: cube, color: BLUE }, b: { mesh: cube, transform: at(4), color: GREEN } });

    assert.equal(find(readPNG($$render.toPNG(clash).png), 'r').count, 0);
    assert.ok(find(readPNG($$render.toPNG(clash, { section: { axis: 'z', atMm: 0 } }).png), 'r').count > 5000);
});

test('focus frames the chosen parts and fades the rest', () => {

    const all = find(readPNG($$render.toPNG(markers).png), 'r').count;

    const sheet = $$render.toPNG(markers, { parts: ['x'] });

    assert.ok(find(readPNG(sheet.png), 'r').count > all * 5);
    assert.equal(find(readPNG(sheet.png), 'g').count, 0);
    assert.deepEqual(sheet.legend, [{ partId: 'x', color: RED }]);
});

test('poses share one camera, one cell each', () => {

    const poses = Array.from({ length: 8 }, (_, i) => ({ x: at(20 + i * 5) }));

    const sheet = $$render.toPNG(markers, { poses }),
        picture = readPNG(sheet.png);

    assert.deepEqual([sheet.width, sheet.height], [1152, 1152]);

    const seen = poses.map((_, i) => ({
        red: find(picture, 'r', (i % 3) * 384, Math.floor(i / 3) * 384, 384),
        green: find(picture, 'g', (i % 3) * 384, Math.floor(i / 3) * 384, 384),
    }));

    seen.forEach(({ red, green }, i) => {

        assert.ok(Math.abs(green.x - seen[0].green.x) < 1 && Math.abs(green.y - seen[0].green.y) < 1);

        if (i) assert.ok(red.x > seen[i - 1].red.x + 5);
    });
});

test('broken and flat meshes still give a picture', () => {

    const point = { x: 0, y: 0, z: 0 };

    const flat = {
        vertices: [point, { x: 0.1, y: 0, z: 0 }, { x: 0, y: 0.1, z: 0 }, point],
        triangles: [[0, 1, 2] as [number, number, number], [0, 0, 1] as [number, number, number], [0, 3, 1] as [number, number, number]],
    };

    assert.ok(find(readPNG($$render.toPNG(model({ sheet: { mesh: flat, color: RED } })).png), 'r').count > 20_000);
    // Seen exactly from the side, a sheet has no area.
    assert.ok($$render.toPNG(model({ sheet: { mesh: flat } }), { views: ['top'] }).png.length > 0);
    assert.ok(
        $$render.toPNG(model({ dot: { mesh: { vertices: [point, point, point], triangles: [[0, 1, 2]] } }, solid: { mesh: cube } }), { section: { axis: 'x', atMm: 0 } }).png
            .length > 0,
    );
});

test('unknown parts, views and sections are named in the error', () => {

    assert.throws(
        () => $$render.toPNG(markers, { parts: ['x', 'wheel'] }),
        (error) => error instanceof DesignFormatError && /Unknown part wheel\. The design has x, y, z, zero\./.test(error.message),
    );
    assert.throws(() => $$render.toPNG(markers, { views: ['above' as 'top'] }), DesignFormatError);
    assert.throws(() => $$render.toPNG(markers, { views: Array.from({ length: 7 }, () => 'front' as const) }), DesignFormatError);
    assert.throws(() => $$render.toPNG(markers, { section: { axis: 'x', atMm: NaN } }), DesignFormatError);
});

test('a picture that takes too long is refused, also in the middle of one part', (t) => {

    // Every plate covers the whole picture.
    const stack = model({ stack: { mesh: joined(...Array.from({ length: 6 }, (_, i) => box([0, 0, i], [100, 100, i + 0.5]))) } });

    // This clock moves on by a millisecond whenever somebody looks at it, so the speed of the computer does not matter.
    let now = 0;

    t.mock.method(performance, 'now', () => now++);

    assert.throws(
        () => $$render.toPNG(stack, { views: ['front'], maxMs: 5 }),
        (error) => error instanceof DesignFormatError && /takes too long to draw/.test(error.message),
    );
    assert.ok($$render.toPNG(stack, { views: ['front'], maxMs: 1e9 }));
});

test('a detailed model stays fast and small', () => {

    const parts = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['ring' + i, { mesh: tube(8, 10, 5, 250), transform: at((i % 6) * 22, Math.floor(i / 6) * 22) }]));

    const started = cpuMs();

    const sheet = $$render.toPNG(model(parts), { colors: 'parts' });

    // 60 000 triangles. The bound leaves room for a slow machine.
    assert.ok(cpuMs() - started < 3000);
    assert.ok(sheet.png.length < 1_000_000);
});
