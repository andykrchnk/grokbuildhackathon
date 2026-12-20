import { execFile } from 'node:child_process';

import { DesignFormatError, MeshDataZod, type Collider, type Vector3, type MeshData, type DesignSource, type EnvironmentObject, type CompiledDesign } from '@repo/types';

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

// Sweep axis-aligned layers at their midplanes. A planar section is a set of
// line segments. Between consecutive endpoints its boundary is linear, so
// pairing ordered crossings produces convex trapezoids and leaves bores open.
function layeredColliders(mesh: MeshData) {

    const { vertices, triangles } = mesh;

    if (triangles.length > 10000) throw new DesignFormatError('Simplify the layered collider below 10000 triangles.');

    const axes = ['x', 'y', 'z'] as const;

    type Axis = (typeof axes)[number];

    const levels = (axis: Axis) =>
        vertices
            .map((p) => p[axis])
            .sort((a, b) => a - b)
            .filter((value, i, all) => !i || all[i - 1] !== value);

    const order = axes.map((axis) => ({ axis, cuts: levels(axis) })).sort((a, b) => a.cuts.length - b.cuts.length);

    const volume =
        Math.abs(
            triangles.reduce((sum, [i, j, k]) => {

                const a = vertices[i],
                    b = vertices[j],
                    c = vertices[k];

                return sum + a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x);
            }, 0),
        ) / 6;

    function sweep(u: Axis, v: Axis, w: Axis, layers: number[]) {

        if (layers.length > 80) return;

        const pieces: Collider[] = [];

        const ends = new Map<string, Vector3[]>();

        let total = 0,
            budget = 4000000;

        for (let l = 1; l < layers.length; l++) {

            const start = layers[l - 1],
                end = layers[l],
                x = (start + end) / 2;

            const segments = [];

            for (const [i, j, k] of triangles) {

                const [a, b, c] = [vertices[i], vertices[j], vertices[k]].sort((p, q) => p[u] - q[u]);

                if (x <= a[u] || x >= c[u]) continue;

                const cross = (p: Vector3, q: Vector3) => {

                    const t = (x - p[u]) / (q[u] - p[u]);

                    return { y: p[v] + t * (q[v] - p[v]), z: p[w] + t * (q[w] - p[w]) };
                };

                const p = cross(a, c),
                    q = x < b[u] ? cross(a, b) : cross(b, c);

                const dy = q.y - p.y,
                    dz = q.z - p.z;

                // Different circular rim tessellations can tilt a side slightly.
                // Reject faces that drift more than 0.05 mm within the layer.
                const tilt = Math.abs(dy * (c[w] - a[w]) - dz * (c[v] - a[v])) / Math.hypot(dy, dz);

                if (!Number.isFinite(tilt) || (tilt * (end - start)) / (c[u] - a[u]) > 0.00005) return;

                if (Math.abs(dy) > 1e-10) segments.push({ p, q, slope: dz / dy });
            }

            // Discard extra points along straight walls introduced by face triangulation.
            const corners = new Map<string, { y: number; slope: number; straight: boolean }>();

            for (const { p, q, slope } of segments)
                for (const { y, z } of [p, q]) {

                    const id = y.toFixed(10) + ',' + z.toFixed(10);

                    const previous = corners.get(id);

                    corners.set(id, { y, slope, straight: !!previous && Math.abs(previous.slope - slope) < 1e-8 });
                }

            const cuts = [...corners.values()]
                .filter((c) => !c.straight)
                .map((c) => c.y)
                .sort((a, b) => a - b);

            budget -= cuts.length * segments.length;

            if (budget < 0) return;

            for (let s = 1; s < cuts.length; s++) {

                const left = cuts[s - 1],
                    right = cuts[s],
                    y = (left + right) / 2;

                if (right - left < 1e-9) continue;

                const hits = segments
                    .filter(({ p, q }) => Math.min(p.y, q.y) <= y && y < Math.max(p.y, q.y))
                    .map(({ p, slope }) => ({ z: p.z + (y - p.y) * slope, slope }))
                    .sort((a, b) => a.z - b.z);

                if (hits.length % 2) return;

                for (let h = 0; h < hits.length; h += 2) {

                    const bottom = hits[h],
                        top = hits[h + 1];

                    const points: Vector3[] = [];

                    for (const strip of [left, right]) {

                        const low = bottom.z + (strip - y) * bottom.slope,
                            high = top.z + (strip - y) * top.slope;

                        if (low > high + 1e-9) return;

                        for (const height of high - low > 1e-9 ? [low, high] : [low]) {

                            const p = { x: 0, y: 0, z: 0 };

                            p[u] = start;
                            p[v] = strip;
                            p[w] = height;
                            points.push(p);
                        }
                    }

                    if (points.length < 3) return;

                    const key = points.map((p) => [p[v].toFixed(9), p[w].toFixed(9)]).join(';');

                    // Extend matching prisms across adjacent layers without duplicating mass.
                    const prior = ends.get(key);

                    if (prior && prior[0][u] === start) {

                        for (const point of prior) point[u] = end;
                    } else {

                        const cap = points.map((p) => ({ ...p, [u]: end }));

                        ends.set(key, cap);
                        pieces.push({ type: 'convexHull', points: [...points, ...cap] });

                        if (pieces.length > 2048) return;
                    }

                    total += (top.z - bottom.z) * (right - left) * (end - start);
                }
            }
        }

        // Reject inconsistent sections if the compound volume differs by over 0.1%.
        if (total > 0 && Math.abs(total - volume) <= volume * 0.001) return pieces;
    }

    for (const { axis: u, cuts: layers } of order) {

        const [v, w] = order.filter((item) => item.axis !== u);

        const result = sweep(u, v.axis, w.axis, layers);

        if (result) return result;
    }

    throw new DesignFormatError('Layered collision requires axis-aligned extrusion layers with a closed mesh and bounded complexity.');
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

    let colliderCount = 0;

    const compounds = new Map<string, Collider[]>();

    const parts = assembly.parts.map(({ geometry, collision, ...part }) => {

        let mesh = meshes.get(geometry);

        if (!mesh) {

            mesh = generateMesh(raw[keys.indexOf(geometry)]);
            meshes.set(geometry, mesh);
        }

        count += mesh.vertices.length + mesh.triangles.length;

        if (count > 300000) throw new DesignFormatError('Design too detailed. Simplify the geometry.');

        if (!collision) return { ...part, mesh, colliders: [{ type: 'mesh' as const, mesh }] };

        if (part.motion !== 'dynamic') throw new DesignFormatError('Layered collision requires a dynamic part.');

        const colliders = compounds.get(geometry) ?? layeredColliders(mesh);

        compounds.set(geometry, colliders);
        colliderCount += colliders.length;

        if (colliderCount > 4096) throw new DesignFormatError('Simplify the design below 4096 layered collider pieces.');

        return { ...part, mesh, colliders };
    });

    const components = parts.map(({ id, name, material }) => ({ id, name, material: material.name }));

    return { assembly: { name: assembly.name, groups: [{ name: 'Parts', components }] }, parts, joints: assembly.joints };
}
