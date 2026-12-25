import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { DesignSource, Quaternion } from '@repo/types';

import { $$cad, type CadRuntime, type KeptSolids } from './index.ts';
import { at, source } from './testing.ts';

process.env.CAD_RUNTIME ??= 'process';

const text = (size = 10) =>
    "import { makeBox } from 'replicad';\nexport function design() { const base = makeBox([0, 0, 0], [" + size + ', 10, 10]), arm = base.clone(); return { base, arm }; }';

/** A compiler that answers with 10 mm cubes and writes down what it was asked for. */
function counting(answer?: (design: string, keys: string[]) => Promise<void>) {

    const asked: { design: string; keys: string[]; rotations: Quaternion[][] }[] = [];

    const corners = [0, 10].flatMap((z) => [0, 10].flatMap((y) => [0, 10].map((x) => [x, y, z])));

    const runtime: CadRuntime = {
        async run(design, keys, signal, { rotations = [] } = {}) {

            asked.push({ design, keys, rotations });
            await answer?.(design, keys);
            signal?.throwIfAborted();

            return keys.map((_, i) => ({
                vertices: corners.flat(),
                triangles: [0, 1, 2, 1, 3, 2],
                boxes: rotations[i].map(({ w }) => (w === 1 ? { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } } : undefined)),
            }));
        },
    };

    return { runtime, asked };
}

/** The same design with another assembly. */
const changed = ({ design, assembly }: DesignSource, change: (assembly: DesignSource['assembly']) => void): DesignSource => {

    const copy = structuredClone(assembly);

    change(copy);

    return { design, assembly: copy };
};

test('a change of the assembly alone uses the solids again', async () => {

    const { runtime, asked } = counting();

    const kept: KeptSolids = new Map();

    const first = source(text(), ['base', 'arm']);

    const hinge = { id: 'hinge', type: 'revolute' as const, partA: 'base', partB: 'arm', frameA: at(), frameB: at(), axis: { x: 0, y: 0, z: 1 } };

    const changes: DesignSource[] = [
        first,
        changed(first, ({ parts }) => (parts[1].transform = at(5, 0, 40))),
        changed(first, ({ parts }) => (parts[1].material = { name: 'Oak', density: 700, friction: 0.5, color: '#aa7744' })),
        changed(first, ({ parts }) => (parts[0].name = 'Base plate')),
        changed(first, ({ parts }) => (parts[1].motion = 'dynamic')),
        changed(first, ({ parts }) => parts.pop()),
        changed(first, ({ parts }) => parts.push({ ...parts[0], id: 'copy', transform: at(0, 90) })),
        changed(first, (assembly) => {

            assembly.parts[1].motion = 'dynamic';
            assembly.joints.push(hinge);
        }),
    ];

    for (const input of changes) {

        const reused = await $$cad.compileDesign(runtime, input, undefined, kept);

        assert.deepEqual(reused, await $$cad.compileDesign(counting().runtime, input));
    }

    assert.equal(asked.length, 1);
});

test('new text, a new solid or a new rotation builds again', async () => {

    const { runtime, asked } = counting();

    const kept: KeptSolids = new Map();

    const compile = (input: DesignSource) => $$cad.compileDesign(runtime, input, undefined, kept);

    const base = source(text(), ['base']);

    await compile(base);
    await compile(source(text(), ['base', 'arm']));
    assert.deepEqual(
        asked.map(({ keys }) => keys),
        [['base'], ['base', 'arm']],
    );

    const turned = changed(base, ({ parts }) => (parts[0].transform = at(0, 0, 0, [0, 0, 1], 90)));

    await compile(turned);
    assert.deepEqual(asked.at(-1)?.rotations, [[at().rotation, turned.assembly.parts[0].transform.rotation]]);
    await compile(turned);
    assert.equal(asked.length, 3);

    await compile(source(text(11), ['base']));
    assert.equal(asked.length, 4);

    // Without a map, or with the one of another run, nothing is shared.
    await $$cad.compileDesign(runtime, base);
    await $$cad.compileDesign(runtime, base, undefined, new Map());
    assert.equal(asked.length, 6);
});

test('the assembly is checked every time', async () => {

    const { runtime, asked } = counting();

    const kept: KeptSolids = new Map();

    const first = source(text(), ['base', 'arm']);

    await $$cad.compileDesign(runtime, first, undefined, kept);

    const twice = changed(first, ({ parts }) => (parts[1].id = 'base'));

    await assert.rejects($$cad.compileDesign(runtime, twice, undefined, kept), /invalid parts/);

    const missing = changed(first, ({ parts }) => (parts[1].geometry = 'wheel'));

    await assert.rejects($$cad.compileDesign(runtime, missing, undefined, kept), /missing geometry for arm \(wheel\)/);

    const many = changed(first, ({ parts }) => {

        for (let i = 0; i < 260; i++) parts.push({ ...parts[0], id: 'part-' + i });
    });

    await assert.rejects($$cad.compileDesign(runtime, many, undefined, kept), /up to 256 parts/);
    assert.equal(asked.length, 1);
});

test('only a few texts stay, and the one used last stays longest', async () => {

    const { runtime, asked } = counting();

    const kept: KeptSolids = new Map();

    const compile = (size: number) => $$cad.compileDesign(runtime, source(text(size), ['base']), undefined, kept);

    for (const size of [1, 2, 3, 1, 4]) await compile(size);

    assert.equal(kept.size, 3);
    assert.equal(asked.length, 4);

    // The second text had to go, because the first was used again after it.
    for (const size of [1, 3, 4]) await compile(size);

    assert.equal(asked.length, 4);
    await compile(2);
    assert.equal(asked.length, 5);
});

test('a build that is still running is shared, and a failed one is not kept', async () => {

    const gate = Promise.withResolvers<void>();

    const { runtime, asked } = counting(async (_, keys) => {

        await gate.promise;

        if (keys.includes('arm')) throw new Error('design() returned no "arm"');
    });

    const kept: KeptSolids = new Map();

    const both = source(text(), ['base', 'arm']);

    const failing = $$cad.compileDesign(runtime, both, undefined, kept);

    // Asks for less than the running build, whose mistake is not its own.
    const smaller = changed(both, ({ parts }) => parts.pop());

    const second = $$cad.compileDesign(runtime, smaller, undefined, kept);

    const third = $$cad.compileDesign(runtime, smaller, AbortSignal.abort(new Error('stopped')), kept);

    gate.resolve();
    await assert.rejects(failing, /returned no "arm"/);
    assert.equal((await second).parts.length, 1);
    await assert.rejects(third, /stopped/);
    assert.equal(asked.length, 2);

    await assert.rejects($$cad.compileDesign(runtime, both, undefined, kept), /returned no "arm"/);
    assert.equal(asked.length, 3);

    // Two versions with the same text at the same time.
    const other = counting(() => new Promise((resolve) => setTimeout(resolve, 20)));

    const own: KeptSolids = new Map();

    const moved = changed(both, ({ parts }) => (parts[1].transform = at(0, 30)));

    const [a, b] = await Promise.all([both, moved].map((input) => $$cad.compileDesign(other.runtime, input, undefined, own)));

    assert.equal(other.asked.length, 1);
    assert.equal(a.parts[1].mesh, b.parts[1].mesh);
    assert.equal(b.parts[1].transform.position.y, 0.03);
});

test('kept solids give the same design as a clean build', { timeout: 60_000 }, async () => {

    const runtime = $$cad.initialize();

    let builds = 0;

    const counted: CadRuntime = {
        run: (...input) => {

            builds++;

            return runtime.run(...input);
        },
    };

    const design =
        "import { makeCylinder } from 'replicad';\nexport function design() {\nconst disc = makeCylinder(30, 8).cut(makeCylinder(5, 20, [0, 0, -5]));\nconst pin = makeCylinder(4.8, 30);\nreturn { disc, pin };\n}";

    const kept: KeptSolids = new Map();

    const first = source(design, ['disc', 'pin']);

    await $$cad.compileDesign(counted, first, undefined, kept);

    const moved = changed(first, ({ parts }) => (parts[1].transform = at(0, 0, -11)));

    const reused = await $$cad.compileDesign(counted, moved, undefined, kept);

    assert.equal(builds, 1);
    assert.deepEqual(reused, await $$cad.compileDesign(runtime, moved));
    assert.deepEqual($$cad.inspectDesign(reused).partIds, ['disc', 'pin']);
});
