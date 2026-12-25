import { execFile, type ExecFileException } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BoxZod, DesignFormatError, MeshDataZod, partBox, type Box, type MeshData, type DesignSource, type CompiledDesign, type Quaternion } from '@repo/types';

import { buildCommand, createWorkFolder, guardOf, isolationProblems, notGuarded, PACKAGE_ROOT, probeCommand, type Guard } from './compiler-process.ts';
import { memoryOfServer } from './memory.ts';
import { createSlots } from './slots.ts';
import { validateSource } from './source.ts';

/** One placed part of a STEP export: position in mm, rotation as a unit quaternion. */
export interface StepPart {
    geometry: string;
    name: string;
    color?: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number; w: number };
}

export interface RunOptions {
    /** For each key the rotations to measure its solid in. */
    rotations?: Quaternion[][];
    /** Export these parts as a STEP file instead of meshing the solids. */
    step?: StepPart[];
}

export interface CadRuntime {
    prewarm?(signal: AbortSignal): void;
    run(design: string, keys: string[], signal?: AbortSignal, options?: RunOptions): Promise<unknown>;
    /** For child processes: what a design could reach if Node's own rules failed. Empty when the system itself keeps it away. */
    findIsolationProblems?(signal?: AbortSignal): Promise<string[]>;
}

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));

const TIME_LIMIT = 35000;

/** How many designs build at once. Each compiler holds a few hundred MB, and the other work needs room beside them. */
export const compilersWith = (memory: number) => (memory < 3e9 ? 2 : 4);

const slots = createSlots({
    places: compilersWith(memoryOfServer()),
    // Enough for a busy moment. A longer queue would only keep people waiting for a build that gives up.
    maxWaiting: 24,
    maxWait: 60000,
    busy: () => new DesignFormatError('The CAD compiler is busy. Try again in a moment.'),
});

const MAX_MESSAGE = 500;

// Text that generated code can influence: one printable line, no host paths, bounded.
function plainText(text: string) {

    let line = text.slice(0, MAX_MESSAGE * 20);

    for (const root of [PACKAGE_ROOT, REPOSITORY]) line = line.replaceAll(pathToFileURL(root).href, '').replaceAll(root, '');

    line = line
        .replace(/(?:file:\/\/)?(?<![\w.)])(?:\/[^\s/'"`:;,()]+)+\/([^\s/'"`:;,()]+)/g, '$1')
        .replace(/[\p{C}\p{Z}]+/gu, ' ')
        .trim();

    return line.length > MAX_MESSAGE ? line.slice(0, MAX_MESSAGE - 3).trimEnd() + '...' : line;
}

/** The runner's JSON, or the reason it reported for a design it could not build. */
function parseResult(stdout: string): unknown {

    let result: unknown;

    try {

        result = JSON.parse(stdout);
    } catch {

        throw new DesignFormatError('CAD returned invalid mesh data.');
    }

    if (result && typeof result === 'object' && 'error' in result) {

        const reason = plainText(String(result.error));

        throw new DesignFormatError(reason.startsWith('design.ts') ? reason : 'design.ts: ' + reason);
    }

    return result;
}

interface RunnerExit {
    error: ExecFileException;
    stderr: string;
    seconds: number;
    limit: number;
}

// The runner reports broken designs itself. What remains is a killed, crashed or oversized build.
function describeExit({ error, stderr, seconds, limit }: RunnerExit) {

    if (error.name === 'AbortError') return 'The CAD build was cancelled.';

    if (String(error.code) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'Design too detailed. Simplify the geometry.';

    const killed = error.killed || error.signal === 'SIGKILL' || error.code === 137;

    const part = [...stderr.matchAll(/^meshing ([A-Za-z0-9_-]{1,128})$/gm)].at(-1)?.[1];

    const stage = part ? ' while meshing "' + part + '"' : ' inside design()';

    if (killed && seconds >= limit - 1)
        return 'design.ts: the build ran longer than ' + limit + ' s and stopped' + stage + '. Use fewer booleans, fillets and repeated details, and check for endless loops.';

    if (killed || error.signal === 'SIGABRT' || error.code === 134) return 'design.ts: the build ran out of memory' + stage + '. Simplify the geometry.';

    return 'Replicad could not build the design. Check the solids and dimensions.';
}

// Printed by the shell and setpriv, which stop before the compiler starts. A design cannot write there.
const NOT_GUARDED = /^(?:sh|setpriv): .*/m;

type Command = (work: string, guard?: Guard) => string[];

function prepare(slot: number, command: Command) {

    const guard = guardOf(slot);

    const work = createWorkFolder(guard);

    const [file, ...args] = command(work, guard);

    return { guard, work, file, args };
}

/**
 * Hosts without Docker (a container platform) run the compiler as a child process. Node's permission rules
 * limit it to the runner, its libraries and a fresh folder. Where the server runs as root, the guard adds a
 * system user of its own and a kernel filter that knows no network, and nothing starts without them.
 * The caller owns the slot; it is free again when the process ends.
 */
function startProcess(slot: number, command: Command, signal?: AbortSignal) {

    let prepared: ReturnType<typeof prepare>;

    try {

        signal?.throwIfAborted();
        prepared = prepare(slot, command);
    } catch (error) {

        slots.release(slot);
        throw error;
    }

    const { guard, work, file, args } = prepared;

    const started = performance.now();

    const { promise, resolve, reject } = Promise.withResolvers<string>();

    const child = execFile(
        file,
        args,
        {
            signal,
            timeout: TIME_LIMIT,
            killSignal: 'SIGKILL',
            maxBuffer: 12 * 1024 * 1024,
            encoding: 'utf8',
            cwd: work,
            env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', CAD_WORK_DIR: work, HOME: work },
        },
        (error, stdout, stderr) => {

            slots.release(slot);
            rmSync(work, { recursive: true, force: true });

            if (!error) return resolve(stdout);

            const seconds = (performance.now() - started) / 1000;

            const cause = guard && NOT_GUARDED.exec(stderr)?.[0];

            if (cause) reject(notGuarded(cause));
            else if (error.code === 'ENOENT') reject(new DesignFormatError('CAD runner unavailable. Install Node.js 24.'));
            else reject(new DesignFormatError(describeExit({ error, stderr, seconds, limit: TIME_LIMIT / 1000 })));
        },
    );

    // The process ended before it read the design. The callback above knows why.
    child.stdin?.on('error', () => {});

    return { guard, input: child.stdin, result: promise };
}

function startProcessRunner(slot: number, signal?: AbortSignal) {

    const { input, result } = startProcess(slot, buildCommand, signal);

    return { input, result: result.then(parseResult) };
}

async function findIsolationProblems(signal?: AbortSignal) {

    const { guard, result } = startProcess(await slots.wait(signal), (_, own) => probeCommand(own), signal);

    return isolationProblems(await result, guard);
}

// The image stops itself first (see the entry point in runner/Dockerfile).
const CONTAINER_TIME_LIMIT = 25;

function startContainer(signal?: AbortSignal) {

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
        'grokbuild-cad:1',
    ];

    const { promise, resolve, reject } = Promise.withResolvers<unknown>();

    const started = performance.now();

    const child = execFile('docker', args, { signal, timeout: TIME_LIMIT, maxBuffer: 12 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {

        if (error) {

            // The CLI can exit before the container on cancellation or oversized output.
            execFile('docker', ['rm', '-f', name], { timeout: 5000 }, () => {});

            // A stopped Docker daemon or a missing runner image exits with code 1
            // or 125; report it as setup, not as a broken design.
            const unavailable = error.code === 'ENOENT' || error.code === 125 || /docker daemon|docker API|docker\.sock|Unable to find image|No such image/i.test(String(stderr));

            const seconds = (performance.now() - started) / 1000;

            reject(
                new DesignFormatError(
                    unavailable
                        ? 'CAD runner unavailable. Start Docker and run pnpm cad:setup.'
                        : describeExit({ error, stderr: String(stderr), seconds, limit: CONTAINER_TIME_LIMIT }),
                ),
            );

            return;
        }

        try {

            resolve(parseResult(stdout));
        } catch (failure) {

            reject(failure);
        }
    });

    child.stdin?.on('error', () => reject(new DesignFormatError('Could not send this design to the CAD runner.')));

    return { input: child.stdin, result: promise };
}

type Runner = ReturnType<typeof startContainer>;

const usesProcess = () => process.env.CAD_RUNTIME === 'process';

export function initialize(): CadRuntime {

    // One unused runner per active edit. Never reuse a container that received design code.
    const waiting = new WeakMap<AbortSignal, Runner>();

    function prewarm(signal: AbortSignal) {

        if (signal.aborted || waiting.has(signal)) return;

        const slot = usesProcess() ? slots.take() : undefined;

        // A busy compiler skips the warmup; the real build waits for its turn.
        if (usesProcess() && slot === undefined) return;

        let runner: Runner;

        try {

            runner = slot === undefined ? startContainer(signal) : startProcessRunner(slot, signal);
        } catch {

            return;
        }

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

    async function run(design: string, keys: string[], signal?: AbortSignal, options?: RunOptions) {

        signal?.throwIfAborted();

        let runner = signal && waiting.get(signal);

        if (signal) waiting.delete(signal);

        runner ??= usesProcess() ? startProcessRunner(await slots.wait(signal), signal) : startContainer(signal);
        runner.input?.end(JSON.stringify({ design, keys, ...options }));

        return runner.result;
    }

    return { run, prewarm, findIsolationProblems };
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

const UNTURNED: Quaternion = { x: 0, y: 0, z: 0, w: 1 };

/**
 * The runner's box around the exact solid, in metres. The solid holds every corner of its mesh and bulges out
 * between them by less than the tolerance of the mesh. A box that says otherwise is left out, because the
 * runner also runs generated code.
 */
function readBox(raw: unknown, mesh: MeshData, rotation: Quaternion): Box | undefined {

    const parsed = BoxZod.safeParse(raw);

    if (!parsed.success) return undefined;

    const metres = ({ x, y, z }: Box['min']) => ({ x: x * 0.001, y: y * 0.001, z: z * 0.001 });

    const box = { min: metres(parsed.data.min), max: metres(parsed.data.max) };

    const rough = partBox({ mesh, transform: { position: { x: 0, y: 0, z: 0 }, rotation } }, 'turned');

    const axes = ['x', 'y', 'z'] as const;

    const size = Math.max(...axes.map((axis) => rough.max[axis] - rough.min[axis]));

    // The mesh has a tolerance of 0.1 mm or a ten thousandth of the part, and coordinates of seven digits.
    const bulge = 2 * Math.max(0.0001, size / 10000);

    const rounding = 1e-5 * Math.max(...axes.flatMap((axis) => [Math.abs(rough.min[axis]), Math.abs(rough.max[axis])]));

    const fits = (beyond: number) => beyond >= -rounding && beyond <= bulge;

    return axes.every((axis) => fits(rough.min[axis] - box.min[axis]) && fits(box.max[axis] - rough.max[axis])) ? box : undefined;
}

/** The rotations of every solid that a design asks for, first the one it is drawn in. */
type Turns = Map<string, Quaternion[]>;

interface Solid {
    mesh: MeshData;
    /** One for each rotation it was measured in, without a box where the runner had none that fits. */
    boxes: { rotation: Quaternion; box?: Box }[];
}

/**
 * The solids of the last design.ts texts of one run. The same text makes the same solids, so a change of the
 * assembly alone finds them here. Every run needs a map of its own, or geometry would get from one design into another.
 */
export type KeptSolids = Map<string, { turns: Turns; solids: Promise<Map<string, Solid>> }>;

/** Enough to undo a change of design.ts. The solids of a detailed design take several MB. */
const KEPT_TEXTS = 3;

const sameTurn = (a: Quaternion) => (b: Quaternion) => a.x === b.x && a.y === b.y && a.z === b.z && a.w === b.w;

const covers = (known: Turns, needed: Turns) => [...needed].every(([key, rotations]) => rotations.every((rotation) => known.get(key)?.some(sameTurn(rotation))));

async function buildSolids(runtime: CadRuntime, design: string, turns: Turns, signal?: AbortSignal) {

    const raw = await runtime.run(design, [...turns.keys()], signal, { rotations: [...turns.values()] });

    if (!Array.isArray(raw) || raw.length !== turns.size) throw new DesignFormatError('Missing CAD geometry.');

    return new Map(
        [...turns].map(([key, rotations], i): [string, Solid] => {

            const result: unknown = raw[i];

            const mesh = generateMesh(result);

            const boxes: unknown[] = result && typeof result === 'object' && 'boxes' in result && Array.isArray(result.boxes) ? result.boxes : [];

            return [key, { mesh, boxes: rotations.map((rotation, n) => ({ rotation, box: readBox(boxes[n], mesh, rotation) })) }];
        }),
    );
}

async function findSolids(runtime: CadRuntime, design: string, turns: Turns, signal?: AbortSignal, kept?: KeptSolids) {

    const known = kept?.get(design);

    if (kept && known && covers(known.turns, turns)) {

        // They may still be built for the assembly before. What stops that build, such as a missing part, need not stop this one.
        const solids = await known.solids.catch(() => undefined);

        signal?.throwIfAborted();

        if (solids) {

            if (kept.get(design) === known) {

                // Back to the end, as the newest one.
                kept.delete(design);
                kept.set(design, known);
            }

            return solids;
        }
    }

    const solids = buildSolids(runtime, design, turns, signal);

    if (kept) {

        kept.delete(design);
        kept.set(design, { turns, solids });

        for (const text of [...kept.keys()].slice(0, -KEPT_TEXTS)) kept.delete(text);

        solids.catch(() => {

            if (kept.get(design)?.solids === solids) kept.delete(design);
        });
    }

    return solids;
}

/** Builds a design. With `kept` it builds no solids that this run already has, but checks the assembly each time. */
export async function compileDesign(runtime: CadRuntime, input: DesignSource, signal?: AbortSignal, kept?: KeptSolids): Promise<CompiledDesign> {

    const { assembly, design } = validateSource(input);

    if (assembly.parts.length > 256) throw new DesignFormatError('CAD preview supports up to 256 parts.');

    const turns: Turns = new Map();

    for (const { geometry, transform } of assembly.parts) {

        const known = turns.get(geometry) ?? [UNTURNED];

        if (!known.some(sameTurn(transform.rotation))) known.push(transform.rotation);
        turns.set(geometry, known);
    }

    const solids = await findSolids(runtime, design, turns, signal, kept);

    let count = 0;

    const parts = assembly.parts.map(({ geometry, ...part }) => {

        const { mesh, boxes } = solids.get(geometry)!;

        const boxIn = (rotation: Quaternion) => boxes.find((item) => sameTurn(rotation)(item.rotation))?.box;

        const own = boxIn(UNTURNED);

        const turned = boxIn(part.transform.rotation);

        count += mesh.vertices.length + mesh.triangles.length;

        if (count > 300000) throw new DesignFormatError('Design too detailed. Simplify the geometry.');

        return { ...part, mesh, colliders: [{ type: 'mesh' as const, mesh }], ...(own && turned && { extent: { own, turned } }) };
    });

    const components = parts.map(({ id, name, material }) => ({ id, name, material: material.name }));

    return { assembly: { name: assembly.name, groups: [{ name: 'Parts', components }] }, parts, joints: assembly.joints };
}
