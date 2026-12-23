import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$experiment, $$harness, type ExportFormat } from '@repo/harness';
import { DesignFormatError } from '@repo/types';

import { $$designs } from './designs.ts';
import { exportResponse } from './export.ts';
import { createPlaces } from './places.ts';
import { createFakeDb } from './test-db.ts';

import type { Workspace } from './access.ts';

// The STEP case uses the real CAD runner on the reference wheel.
process.env.CAD_RUNTIME ??= 'process';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const root = await mkdtemp(join(tmpdir(), 'export-'));

afterAll(() => rm(root, { recursive: true, force: true }));

const brief = { task: { requirements: 'Export a design' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] };

const material = { name: 'PLA plastic', density: 1240, friction: 0.5 };

// One 10 mm right triangle in the XY plane, in metres.
const mesh = {
    vertices: [
        { x: 0, y: 0, z: 0 },
        { x: 0.01, y: 0, z: 0 },
        { x: 0, y: 0.01, z: 0 },
    ],
    triangles: [[0, 1, 2]],
};

const half = Math.SQRT1_2;

// A second copy moved 100 mm along +X and turned 90 degrees about +Y.
const placed = { position: { x: 0.1, y: 0, z: 0 }, rotation: { x: 0, y: half, z: 0, w: half } };

async function experiment() {

    const target = { root, experimentId: crypto.randomUUID() };

    await $$experiment.create(target, brief);

    return target;
}

async function savePreview(target: { root: string; experimentId: string }) {

    const parts = [
        { id: 'plate', name: 'Plate', material, motion: 'fixed', mesh, transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } },
        { id: 'flap', name: 'Flap', material, motion: 'dynamic', mesh, transform: placed },
    ];

    const assembly = { name: 'Wheel & Axle (v2)', groups: [{ name: 'Parts', components: parts.map(({ id, name }) => ({ id, name, material: material.name })) }] };

    await writeFile(join(root, target.experimentId, 'preview.json'), JSON.stringify({ assembly, parts, joints: [] }));
}

function readTriangles(bytes: Uint8Array) {

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const count = view.getUint32(80, true);

    return Array.from({ length: count }, (_, i) => {

        const floats = Array.from({ length: 12 }, (_, j) => view.getFloat32(84 + i * 50 + j * 4, true));

        return { normal: floats.slice(0, 3), vertices: [floats.slice(3, 6), floats.slice(6, 9), floats.slice(9, 12)], attribute: view.getUint16(84 + i * 50 + 48, true) };
    });
}

function expectClose(actual: number[], expected: number[]) {

    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 4));
}

function expectVertices(actual: number[][], ...expected: number[][]) {

    expected.forEach((vertex, i) => expectClose(actual[i], vertex));
}

test('STL holds every preview triangle in world millimetres with face normals', async () => {

    const target = await experiment();

    await savePreview(target);

    const { filename, mediaType, bytes } = await $$harness.exportDesign({ ...target, runtime: null }, 'stl');

    expect(filename).toBe('wheel-axle-v2.stl');
    expect(mediaType).toBe('model/stl');
    // 80-byte header, a uint32 count and 50 bytes per triangle.
    expect(bytes.byteLength).toBe(84 + 2 * 50);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).not.toBe('solid');

    const triangles = readTriangles(bytes);

    expect(triangles).toHaveLength(2);

    const [plate, flap] = triangles;

    expectClose(plate.normal, [0, 0, 1]);
    expectVertices(plate.vertices, [0, 0, 0], [10, 0, 0], [0, 10, 0]);
    expect(plate.attribute).toBe(0);

    // Turned (x, y, z) -> (z, y, -x), then offset by 100 mm.
    expectVertices(flap.vertices, [100, 0, 0], [100, 0, -10], [100, 10, 0]);
    expectClose(flap.normal, [1, 0, 0]);
});

test('STEP and STL of the reference wheel come from the real CAD runner', async () => {

    const target = await experiment();

    const workspace = join(root, target.experimentId, 'workspace');

    await mkdir(workspace, { recursive: true });

    for (const name of ['design.ts', 'assembly.json']) await writeFile(join(workspace, name), await readFile(new URL(name, reference), 'utf8'));

    const sandbox = $$harness.createSandbox();

    const { filename, mediaType, bytes } = await $$harness.exportDesign({ ...target, runtime: null }, 'step', sandbox);

    const text = new TextDecoder().decode(bytes);

    expect(filename).toBe('wheel-and-axle.step');
    expect(mediaType).toBe('model/step');
    expect(text.startsWith('ISO-10303-21;')).toBe(true);
    expect(text).toContain("'Axle'");
    expect(text).toContain("'Wheel'");
    expect(text.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);

    // The STL of the built preview carries exactly its meshes' triangles.
    const compiled = await sandbox.compile(await $$experiment.readSource(target));

    await writeFile(join(root, target.experimentId, 'preview.json'), JSON.stringify(compiled));

    const stl = await $$harness.exportDesign({ ...target, runtime: null }, 'stl');

    // Accents leave plain letters in the download name.
    await writeFile(join(root, target.experimentId, 'preview.json'), JSON.stringify({ ...compiled, assembly: { ...compiled.assembly, name: 'Držiak čerešňový' } }));
    expect((await $$harness.exportDesign({ ...target, runtime: null }, 'stl')).filename).toBe('drziak-ceresnovy.stl');

    const triangles = compiled.parts.reduce((total, part) => total + part.mesh.triangles.length, 0);

    expect(new DataView(stl.bytes.buffer).getUint32(80, true)).toBe(triangles);
    expect(stl.bytes.byteLength).toBe(84 + triangles * 50);
}, 60000);

test('the export route answers with a named attachment and rejects bad requests', async () => {

    const target = await experiment();

    const call = (query: string, method = 'GET') =>
        exportResponse(new Request('http://localhost/export?' + query, { method }), { store: { root }, places: createPlaces(), workspace: 'team' });

    const ok = await call(`experimentId=${target.experimentId}&format=stl`);

    // No preview has been built yet.
    expect(ok.status).toBe(404);

    await savePreview(target);

    const download = await call(`experimentId=${target.experimentId}&format=stl`);

    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('model/stl');
    expect(download.headers.get('content-disposition')).toBe('attachment; filename="wheel-axle-v2.stl"');
    expect((await download.arrayBuffer()).byteLength).toBe(184);

    expect((await call(`experimentId=${target.experimentId}&format=obj`)).status).toBe(400);
    expect((await call('format=stl')).status).toBe(400);
    expect((await call('experimentId=..%2F..%2Fetc&format=stl')).status).toBe(400);
    expect((await call(`experimentId=${crypto.randomUUID()}&format=stl`)).status).toBe(404);
    expect((await call(`experimentId=${crypto.randomUUID()}&format=step`)).status).toBe(404);
    expect((await call(`experimentId=${target.experimentId}&format=stl`, 'POST')).status).toBe(405);

    // An empty workspace is not a valid design: a 400 with the reason, not a server error.
    const invalid = await call(`experimentId=${target.experimentId}&format=step`);

    expect(invalid.status).toBe(400);
    expect(typeof ((await invalid.json()) as { error: unknown }).error).toBe('string');

    await expect($$harness.exportDesign({ ...target, runtime: null }, 'obj' as ExportFormat)).rejects.toBeInstanceOf(DesignFormatError);
});

test('a design is exported only for its own workspace, and nobody else learns that it exists', async () => {

    const target = await experiment();

    await savePreview(target);

    const { db } = createFakeDb();

    const owner = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

    const { id: designId } = await $$designs.create({ db, workspace: owner });

    await $$designs.reserveExperiment({ db, designId, experimentId: target.experimentId });

    const ask = async (workspace: Workspace, experimentId: string) => {

        const response = await exportResponse(new Request(`http://localhost/export?experimentId=${experimentId}&format=stl`), {
            store: { root },
            places: createPlaces(),
            db,
            workspace,
        });

        return { status: response.status, text: await response.text() };
    };

    const unknown = await ask(owner, crypto.randomUUID());

    expect(unknown.status).toBe(404);
    expect(await ask('acct:9a63c1b4-1111-4c1b-9a63-5b1f0c2d4e6f', target.experimentId)).toEqual(unknown);
    expect(await ask('team', target.experimentId)).toEqual(unknown);
    expect((await ask(owner, target.experimentId)).status).toBe(200);
});

test('an earlier iteration is exported as it was saved, not as the design is now', async () => {

    const target = await experiment();

    await savePreview(target);

    const iterationId = crypto.randomUUID();

    const snapshot = join(root, target.experimentId, 'iterations', iterationId);

    await mkdir(join(snapshot, 'source'), { recursive: true });

    for (const name of ['design.ts', 'assembly.json']) await writeFile(join(snapshot, 'source', name), await readFile(new URL(name, reference), 'utf8'));

    const saved = JSON.parse(await readFile(join(root, target.experimentId, 'preview.json'), 'utf8'));

    await writeFile(join(snapshot, 'assembly.json'), JSON.stringify({ ...saved, assembly: { ...saved.assembly, name: 'First try' }, parts: saved.parts.slice(0, 1) }));

    const sources: string[] = [];

    const sandbox = {
        ...$$harness.createSandbox(),
        exportStep: async (source: { assembly: { name: string } }) => {

            sources.push(source.assembly.name);

            return new Uint8Array([1]);
        },
    };

    const call = (query: string) =>
        exportResponse(new Request(`http://localhost/export?experimentId=${target.experimentId}&${query}`), {
            store: { root },
            places: createPlaces(),
            workspace: 'team',
            sandbox,
        });

    const earlier = await call(`format=stl&iterationId=${iterationId}`);

    expect(earlier.headers.get('content-disposition')).toBe('attachment; filename="first-try.stl"');
    expect((await earlier.arrayBuffer()).byteLength).toBe(134);
    expect((await (await call('format=stl')).arrayBuffer()).byteLength).toBe(184);

    const step = await call(`format=step&iterationId=${iterationId}`);

    expect(step.headers.get('content-disposition')).toBe('attachment; filename="wheel-and-axle.step"');
    expect(sources).toEqual(['Wheel and axle']);

    expect((await call(`format=stl&iterationId=${crypto.randomUUID()}`)).status).toBe(404);
    expect((await call('format=stl&iterationId=..%2F..%2Fworkspace')).status).toBe(400);
});
