import { test } from 'node:test';
import assert from 'node:assert/strict';

import { meshKey, prepareMesh } from './mesh.ts';

/** A box as CAD kernels write it: four own corners per face. Sizes in metres. */
function box(size: [number, number, number]) {

    const positions: number[] = [],
        index: number[] = [];

    for (const axis of [0, 1, 2]) {

        for (const side of [-1, 1]) {

            const start = positions.length / 3;

            for (const [a, b] of [
                [-1, -1],
                [1, -1],
                [1, 1],
                [-1, 1],
            ]) {

                const point = [0, 0, 0];

                point[axis] = side;
                point[(axis + 1) % 3] = a;
                point[(axis + 2) % 3] = b;
                positions.push(...point.map((value, i) => (value * size[i]) / 2));
            }

            index.push(...(side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((i) => start + i));
        }
    }

    return [new Float32Array(positions), new Uint32Array(index)] as const;
}

/** A closed cylinder along z: one side face and two caps. */
function cylinder(radius: number, length: number, steps = 48) {

    const positions: number[] = [],
        index: number[] = [];

    const ring = (z: number) => {

        const start = positions.length / 3;

        for (let i = 0; i <= steps; i++) positions.push(radius * Math.cos((i / steps) * 2 * Math.PI), radius * Math.sin((i / steps) * 2 * Math.PI), z);

        return start;
    };

    const low = ring(-length / 2),
        high = ring(length / 2);

    for (let i = 0; i < steps; i++) index.push(low + i, low + i + 1, high + i + 1, low + i, high + i + 1, high + i);

    for (const side of [-1, 1]) {

        const start = ring((side * length) / 2);

        for (let i = 1; i < steps - 1; i++) index.push(...(side > 0 ? [start, start + i, start + i + 1] : [start, start + i + 1, start + i]));
    }

    return [new Float32Array(positions), new Uint32Array(index), (steps + 1) * 2] as const;
}

const axes = (code: number) => ({ along: Math.floor(code) % 3, turned: code >= 9 });

test('a box keeps flat faces and sharp corners', () => {

    const { normals, edges, turned, surface } = prepareMesh(...box([0.2, 0.04, 0.02]));

    for (let i = 0; i < normals.length; i += 3) {

        const along = [normals[i], normals[i + 1], normals[i + 2]].map(Math.abs).sort();

        assert.ok(along[2] > 0.999 && along[1] < 1e-3);
    }

    assert.equal(turned, false);
    // Twelve edges of two points each, none doubled where faces meet.
    assert.equal(edges.length / 6, 12);
    // Millimetres from the centre, with x along the longest side.
    assert.equal(axes(surface[3]).along, 0);
    assert.equal(Math.round(Math.abs(surface[0])), 100);
});

test('a cylinder shades round, with an edge only at its rims', () => {

    const [positions, index, side] = cylinder(0.005, 0.06);

    const { normals, edges, turned, surface } = prepareMesh(positions, index);

    for (let i = 0; i < side; i++) {

        const x = positions[i * 3],
            y = positions[i * 3 + 1];

        assert.ok((normals[i * 3] * x + normals[i * 3 + 1] * y) / 0.005 > 0.999);
        assert.ok(Math.abs(normals[i * 3 + 2]) < 1e-3);
    }

    // No line runs along the smooth side, not even at its seam.
    for (let i = 0; i < edges.length; i += 6) assert.ok(Math.abs(edges[i + 2] - edges[i + 5]) < 1e-6);

    assert.ok(edges.length > 0);
    assert.equal(turned, true);
    assert.deepEqual(axes(surface[3]), { along: 2, turned: true });
});

test('equal meshes share a key and any change gives another', () => {

    const [positions, index] = box([0.1, 0.1, 0.1]);

    const moved = positions.slice();

    moved[4] += 1e-5;
    assert.equal(meshKey(positions, index), meshKey(positions.slice(), index.slice()));
    assert.notEqual(meshKey(positions, index), meshKey(moved, index));
});
