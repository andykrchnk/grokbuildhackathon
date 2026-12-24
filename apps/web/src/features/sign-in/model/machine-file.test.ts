import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { POSE, readMachine } from './machine-file.ts';

const folder = mkdtempSync(join(tmpdir(), 'machine-'));

after(() => rmSync(folder, { recursive: true }));

function read(file: string | URL) {

    const bytes = gunzipSync(readFileSync(file));

    return readMachine(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

test('a packed design comes back with its parts, points and triangles', () => {

    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: i & 1 ? 0.2 : -0.1, y: i & 2 ? 0.05 : 0, z: i & 4 ? 0.3 : 0.1 }));

    const triangles = [
        [0, 2, 1],
        [1, 2, 3],
        [4, 5, 6],
        [5, 7, 6],
        [0, 1, 4],
        [1, 5, 4],
        [2, 6, 3],
        [3, 6, 7],
        [0, 4, 2],
        [2, 4, 6],
        [1, 3, 5],
        [3, 7, 5],
    ];

    const transform = { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const source = join(folder, 'box.json');

    const packed = join(folder, 'box.bin');

    writeFileSync(source, JSON.stringify({ parts: [{ id: 'box', name: 'Box', material: { name: 'steel' }, transform, mesh: { vertices: corners, triangles } }] }));
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../../scripts/pack-machine.mjs', import.meta.url)), source, packed]);

    const [box, ...others] = read(packed).parts;

    assert.equal(others.length, 0);
    assert.equal(box.id, 'box');
    assert.deepEqual(box.transform, transform);
    assert.equal(box.index.length, triangles.length * 3);

    const bounds = (axis: number) =>
        box.positions.filter((_, i) => i % 3 === axis).reduce(([min, max], value) => [Math.min(min, value), Math.max(max, value)], [Infinity, -Infinity]);

    for (const [axis, min, max] of [
        [0, -0.1, 0.2],
        [1, 0, 0.05],
        [2, 0.1, 0.3],
    ]) {

        assert.ok(Math.abs(bounds(axis)[0] - min) < 1e-5);
        assert.ok(Math.abs(bounds(axis)[1] - max) < 1e-5);
    }
});

test('the machines of the sign-in screen are whole', () => {

    const crane = read(new URL('../assets/crane.bin', import.meta.url));

    assert.deepEqual(crane.parts.map(({ id }) => id).toSorted(), ['base', 'crank', 'drum', 'hook', 'jib', 'pawl', 'rearpulley', 'rope', 'tippulley', 'tower']);

    const rover = read(new URL('../assets/rover.bin', import.meta.url));

    assert.equal(rover.parts.length, 5);
    assert.equal(rover.replay!.poses.length, rover.replay!.frames * rover.parts.length * POSE);

    // The scene shows how the chassis crosses the line at five meters, so the record has to go that far.
    const [first, last] = [0, rover.replay!.frames - 1].map((frame) => rover.replay!.poses[frame * rover.parts.length * POSE]);

    assert.ok(last - first > 5);
});
