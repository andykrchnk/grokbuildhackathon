import { execFile } from 'node:child_process';

import { DesignFormatError, MeshDataZod, type MeshData, type DesignSource, type EnvironmentObject, type CompiledDesign } from '@repo/types';

import { validateSource } from './source.ts';

interface Scene {
    parts: DesignSource['assembly']['parts'];
    objects: EnvironmentObject[];
}

export interface CadRuntime {
    prewarm?(signal: AbortSignal): void;
    run(design: string, keys: string[], signal?: AbortSignal, scene?: Scene): Promise<unknown>;
}

function startRunner(signal?: AbortSignal) {

    signal?.throwIfAborted();

    const name = 'cad-' + crypto.randomUUID();

    const args = [
        'run',
        '--rm',
        '--pull=never',
        '-i',
        '--name',
        name,
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--log-driver',
        'none',
        '--user',
        '1000:1000',
        '--cpus',
        '1',
        '--memory',
        '768m',
        '--memory-swap',
        '768m',
        '--pids-limit',
        '48',
        '--tmpfs',
        '/app/packages/cad/work:rw,noexec,nosuid,nodev,size=8m,uid=1000,gid=1000',
        'grokbuild-cad:2',
    ];

    const { promise, resolve, reject } = Promise.withResolvers<unknown>();

    const child = execFile('docker', args, { signal, timeout: 35000, maxBuffer: 12 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {

        if (error) {

            // The CLI can exit before the container on cancellation or oversized output.
            execFile('docker', ['rm', '-f', name], { timeout: 5000 }, () => {});

            const unavailable = error.code === 'ENOENT' || error.code === 125;

            reject(
                new DesignFormatError(
                    unavailable ? 'CAD runner unavailable. Start Docker and run pnpm cad:setup.' : 'Replicad could not build the design. Check the solids and dimensions.',
                ),
            );

            return;
        }

        try {

            resolve(JSON.parse(stdout));
        } catch {

            reject(new DesignFormatError('CAD returned invalid mesh data.'));
        }
    });

    child.stdin?.on('error', () => reject(new DesignFormatError('Could not send this design to the CAD runner.')));

    return { input: child.stdin, result: promise };
}

export function initialize(): CadRuntime {

    // One unused runner per active edit. Never reuse a container that received design code.
    const waiting = new WeakMap<AbortSignal, ReturnType<typeof startRunner>>();

    function prewarm(signal: AbortSignal) {

        if (signal.aborted || waiting.has(signal)) return;

        const runner = startRunner(signal);

        waiting.set(signal, runner);

        function discard() {

            if (waiting.get(signal) !== runner) return;
            waiting.delete(signal);
            runner.input?.end();
        }

        // Release speculative builds when a write doesn't produce a usable file pair.
        const expiry = setTimeout(discard, 2000);

        function cleanup() {

            clearTimeout(expiry);
            discard();
        }

        // A failed warmup is retried by the next real build, which reports any error.
        void runner.result.then(cleanup, cleanup);
    }

    function run(design: string, keys: string[], signal?: AbortSignal, scene: Scene = { parts: [], objects: [] }) {

        signal?.throwIfAborted();

        const runner = (signal && waiting.get(signal)) ?? startRunner(signal);

        if (signal) waiting.delete(signal);

        runner.input?.end(JSON.stringify({ design, keys, scene }));

        return runner.result.then((result) => {

            if (!result || typeof result !== 'object' || !('meshes' in result) || !('overlaps' in result) || !Array.isArray(result.overlaps))
                throw new DesignFormatError('Invalid CAD inspection result.');

            const names = [...scene.parts.map((part) => part.id), ...scene.objects.map((object) => 'environment/' + object.id)];

            const conflicts = result.overlaps.slice(0, 8).map((pair: unknown) => {

                if (!pair || typeof pair !== 'object' || !('i' in pair) || !('j' in pair) || !('volume' in pair)) throw new DesignFormatError('Invalid CAD intersection.');

                const { i, j, volume } = pair;

                if (
                    typeof i !== 'number' ||
                    typeof j !== 'number' ||
                    !Number.isInteger(i) ||
                    !Number.isInteger(j) ||
                    i < 0 ||
                    i >= scene.parts.length ||
                    j <= i ||
                    j >= names.length ||
                    typeof volume !== 'number' ||
                    !Number.isFinite(volume) ||
                    volume <= 0
                )
                    throw new DesignFormatError('Invalid CAD intersection.');

                return names[i] + ' / ' + names[j] + ' (' + volume.toFixed(3) + ' mm³)';
            });

            if (conflicts.length) throw new DesignFormatError('Remove initial solid overlaps before simulation: ' + conflicts.join(', '));

            return result.meshes;
        });
    }

    return { run, prewarm };
}

export function generateMesh(raw: unknown): MeshData {

    if (!raw || typeof raw !== 'object' || !('vertices' in raw) || !('triangles' in raw)) throw new DesignFormatError('Missing CAD mesh.');

    const { vertices, triangles } = raw;

    if (
        !Array.isArray(vertices) ||
        !Array.isArray(triangles) ||
        vertices.length % 3 ||
        triangles.length % 3 ||
        vertices.length + triangles.length > 900000 ||
        !triangles.every((index) => Number.isSafeInteger(index) && index >= 0 && index < vertices.length / 3) ||
        !vertices.every((value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e9)
    )
        throw new DesignFormatError('Invalid CAD coordinates.');

    const positions = [];

    const faces = [];

    for (let i = 0; i < vertices.length; i += 3) positions.push({ x: vertices[i] * 0.001, y: vertices[i + 1] * 0.001, z: vertices[i + 2] * 0.001 });

    for (let i = 0; i < triangles.length; i += 3) faces.push([triangles[i], triangles[i + 1], triangles[i + 2]]);

    const result = MeshDataZod.safeParse({ vertices: positions, triangles: faces });

    if (!result.success) throw new DesignFormatError('Invalid CAD triangle mesh.');

    return result.data;
}

export async function compileDesign(runtime: CadRuntime, input: DesignSource, signal?: AbortSignal, objects: EnvironmentObject[] = []): Promise<CompiledDesign> {

    const { assembly, design } = validateSource(input);

    if (assembly.parts.length > 256) throw new DesignFormatError('CAD preview supports up to 256 parts.');

    const keys: string[] = [];

    for (const { geometry } of assembly.parts) {

        if (!keys.includes(geometry)) keys.push(geometry);
    }

    const raw = await runtime.run(design, keys, signal, { parts: assembly.parts, objects: objects.filter(({ shape }) => shape.type === 'box' || shape.type === 'sphere') });

    if (!Array.isArray(raw) || raw.length !== keys.length) throw new DesignFormatError('Missing CAD geometry.');

    const meshes = new Map<string, MeshData>();

    let count = 0;

    const parts = assembly.parts.map(({ geometry, ...part }) => {

        let mesh = meshes.get(geometry);

        if (!mesh) {

            mesh = generateMesh(raw[keys.indexOf(geometry)]);
            meshes.set(geometry, mesh);
        }

        count += mesh.vertices.length + mesh.triangles.length;

        if (count > 300000) throw new DesignFormatError('Design too detailed. Simplify the geometry.');

        return { ...part, mesh, colliders: [{ type: 'mesh' as const, mesh }] };
    });

    const components = parts.map(({ id, name, material }) => ({ id, name, material: material.name }));

    return { assembly: { name: assembly.name, groups: [{ name: 'Parts', components }] }, parts, joints: assembly.joints };
}
