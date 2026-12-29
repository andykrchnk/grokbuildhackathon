import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $$stress } from '@repo/physics';
import { type DesignPreview, gradeOf, type Load, type MeshData, type StressTest, type Vector3 } from '@repo/types';

import type { TestContext } from 'node:test';

export type Point = readonly [number, number, number];

export const at = ([x, y, z]: Point): Vector3 => ({ x, y, z });

/** A block from one corner to the other, in millimetres. */
export function block(a: Point, b: Point): MeshData {

    const vertices = Array.from({ length: 8 }, (_, i) => at([(i & 1 ? b : a)[0] / 1000, (i & 2 ? b : a)[1] / 1000, (i & 4 ? b : a)[2] / 1000]));

    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]; // prettier-ignore

    return { vertices, triangles: quads.flatMap(([p, q, r, s]): MeshData['triangles'] => [[p, q, r], [p, r, s]]) }; // prettier-ignore
}

/** An outline in x and y, stretched along Z. The rectangles [x, y, x, y] fill the outline. */
export function prism(outline: (readonly [number, number])[], filled: (readonly [number, number, number, number])[], depth: number): MeshData {

    const vertices: Vector3[] = [],
        triangles: MeshData['triangles'] = [];

    const quad = (...corners: [Point, Point, Point, Point]) => {

        const start = vertices.length;

        vertices.push(...corners.map(([x, y, z]) => at([x / 1000, y / 1000, z / 1000])));
        triangles.push([start, start + 1, start + 2], [start, start + 2, start + 3]);
    };

    outline.forEach(([x, y], i) => {

        const [u, v] = outline[(i + 1) % outline.length];

        quad([x, y, 0], [u, v, 0], [u, v, depth], [x, y, depth]);
    });

    for (const [x, y, u, v] of filled) {

        quad([x, y, 0], [x, v, 0], [u, v, 0], [u, y, 0]);
        quad([x, y, depth], [u, y, depth], [u, v, depth], [x, v, depth]);
    }

    return { vertices, triangles };
}

/** Two legs of 100 mm that stand on a common foot, with a slot between them. */
export function fork(leg: number, slot: number, depth: number) {

    const [low, top] = [leg + slot, 2 * leg + slot];

    return prism([[0, 0], [120, 0], [120, leg], [20, leg], [20, low], [120, low], [120, top], [0, top]], [[0, 0, 20, top], [20, 0, 120, leg], [20, low, 120, top]], depth); // prettier-ignore
}

/** The same part turned about Z by some degrees, and a point or force turned with it. */
export function turned(degrees: number) {

    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];

    const turn = ([x, y, z]: Point): Point => [c * x - s * y, s * x + c * y, z];

    return { turn, mesh: ({ vertices, triangles }: MeshData): MeshData => ({ vertices: vertices.map(({ x, y, z }) => at(turn([x, y, z]))), triangles }) };
}

/** A round bar or pipe that stands along Z. */
export function tube(radius: number, length: number, bore = 0, sides = 64): MeshData {

    const vertices: Vector3[] = [],
        triangles: MeshData['triangles'] = [];

    for (const r of bore ? [radius, bore] : [radius]) {

        const start = vertices.length;

        const isBore = r === bore && bore > 0;

        for (let i = 0; i < sides; i++) {

            const angle = (i / sides) * 2 * Math.PI;

            for (const z of [0, length]) vertices.push(at([(r * Math.cos(angle)) / 1000, (r * Math.sin(angle)) / 1000, z / 1000]));

            const [p, q, s, t] = [i * 2, i * 2 + 1, ((i + 1) % sides) * 2, ((i + 1) % sides) * 2 + 1].map((v) => v + start);

            triangles.push(...(isBore ? ([[p, q, s], [s, q, t]] as const) : ([[p, s, q], [s, t, q]] as const)).map(([a, b, c]): [number, number, number] => [a, b, c])); // prettier-ignore
        }
    }

    for (let i = 0; i < sides; i++) {

        const j = (i + 1) % sides;

        if (bore) {

            const inner = sides * 2;

            triangles.push([i * 2, inner + i * 2, j * 2], [j * 2, inner + i * 2, inner + j * 2]);
            triangles.push([i * 2 + 1, j * 2 + 1, inner + i * 2 + 1], [j * 2 + 1, inner + j * 2 + 1, inner + i * 2 + 1]);
        } else if (i > 0 && i < sides - 1) {

            triangles.push([0, j * 2, i * 2], [1, i * 2 + 1, j * 2 + 1]);
        }
    }

    return { vertices, triangles };
}

const steel = { ...gradeOf('steel-s235')!, youngGPa: 200, poisson: 0.3 };

export const force = (on: Point, value: Point): Load => ({ id: 'push', kind: 'force', on: [at(on)], force: at(value) });

export const hold = (on: Point, kind: 'fixed' | 'slides' | 'rests' = 'fixed') => ({ id: 'hold', on: [at(on)], kind });

export const near = (value: number, wanted: number, share: number) => assert.ok(Math.abs(value / wanted - 1) < share, `${value} is not within ${share * 100}% of ${wanted}`);

export const run = (mesh: MeshData, setup: Pick<StressTest, 'holds' | 'loads' | 'gravity'>, extra = {}) =>
    $$stress.test({ mesh, density: 7850, strength: steel, test: setup, ...extra });

export const doubtsIn = ({ doubts }: { doubts: { text: string }[] }) => doubts.map(({ text }) => text).join();

export const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

export const frame = (x: number, y: number, z: number) => ({ ...still, position: { x, y, z } });

export const aluminium = { name: 'Aluminium', density: 2700, friction: 0.4 };

/** A stand, an arm on it and a weight that a motor turns at the end of the arm. */
export const crane = {
    revision: crypto.randomUUID(),
    assembly: { id: 'crane', name: 'Crane', groups: [{ id: 'all', name: 'All', components: ['stand', 'arm', 'load'].map((id) => ({ id, name: id, material: 'Aluminium' })) }] },
    parts: [
        { id: 'stand', name: 'Stand', material: aluminium, transform: still, motion: 'fixed', mesh: block([-20, 0, -20], [20, 100, 20]) },
        { id: 'arm', name: 'Arm', material: aluminium, transform: frame(0, 0.1, 0), motion: 'dynamic', mesh: block([-10, 0, -10], [150, 10, 10]) },
        { id: 'load', name: 'Load', material: { ...aluminium, name: 'Mystery' }, transform: frame(0.15, 0.1, 0), motion: 'dynamic', mesh: block([0, 0, -10], [20, 10, 10]) },
    ],
    joints: [
        { id: 'foot', type: 'fixed', partA: 'stand', partB: 'arm', frameA: frame(0, 0.1, 0), frameB: still },
        {
            id: 'tip',
            type: 'revolute',
            partA: 'arm',
            partB: 'load',
            frameA: frame(0.15, 0.005, 0),
            frameB: frame(0, 0.005, 0),
            axis: { x: 1, y: 0, z: 0 },
            motor: { targetVelocity: 1, maxTorque: 0.2 },
        },
    ],
} as unknown as DesignPreview;

export async function project(t: TestContext) {

    const root = await mkdtemp(join(tmpdir(), 'stress-'));

    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'crane'));
    await writeFile(join(root, 'crane', 'preview.json'), JSON.stringify(crane));

    return { root, experimentId: 'crane' };
}
