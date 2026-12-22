import { execFile, type ExecFileException } from 'node:child_process';
import { chownSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DesignFormatError, MeshDataZod, type MeshData, type DesignSource, type CompiledDesign } from '@repo/types';

import { validateSource } from './source.ts';

/** One placed part of a STEP export: position in mm, rotation as a unit quaternion. */
export interface StepPart {
    geometry: string;
    name: string;
    color?: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number; w: number };
}

export interface CadRuntime {
    prewarm?(signal: AbortSignal): void;
    run(design: string, keys: string[], signal?: AbortSignal, step?: StepPart[]): Promise<unknown>;
}

const RUNNER = fileURLToPath(new URL('../runner/run.mjs', import.meta.url));

const WORK_ROOT = fileURLToPath(new URL('../', import.meta.url));

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));

// Hosts without Docker (a container platform) run the compiler as a child process that cannot
// read secrets or touch the host: Node's permission model limits it to the CAD package, its two
// libraries and a fresh work directory, with no child processes, workers or addons. Where
// the server runs as root, CAD_UID/CAD_GID also move it to an unprivileged user. Docker stays the
// default because it also removes network access.
let libraries: string[] | undefined;

// pnpm links every library from its store, so replicad's own dependencies resolve there.
// The store holds published package code only; secrets, experiments and /proc stay unreadable.
function readable() {

    libraries ??= ['replicad', 'replicad-opencascadejs'].map((name) => {

        const real = realpathSync(join(WORK_ROOT, 'node_modules', name));

        const store = real.lastIndexOf(sep + '.pnpm' + sep);

        return store < 0 ? dirname(real) : real.slice(0, store + 6);
    });

    return [WORK_ROOT, ...libraries].map((path) => '--allow-fs-read=' + path);
}

// Each compiler holds a few hundred MB; more at once would exhaust a small container.
const MAX_PROCESSES = 4;

// A build that finds every compiler taken waits this long for one of them.
const MAX_WAIT = 60000;

const TIME_LIMIT = 35000;

let running = 0;

const waitingBuilds: (() => void)[] = [];

function release() {

    // Hand the slot straight to the oldest waiting build, so a warmup can't take it in between.
    const next = waitingBuilds.shift();

    if (next) next();
    else running--;
}

function takeSlot() {

    if (running >= MAX_PROCESSES) return false;
    running++;

    return true;
}

/** Resolves once this build owns a compiler slot. */
async function waitForSlot(signal?: AbortSignal) {

    signal?.throwIfAborted();

    if (takeSlot()) return;

    const { promise, resolve, reject } = Promise.withResolvers<void>();

    function leave(reason: unknown) {

        const place = waitingBuilds.indexOf(resolve);

        if (place >= 0) waitingBuilds.splice(place, 1);
        reject(reason);
    }

    const cancel = () => leave(signal?.reason);

    const timer = setTimeout(() => leave(new DesignFormatError('The CAD compiler is busy. Try again in a moment.')), MAX_WAIT);

    waitingBuilds.push(resolve);
    signal?.addEventListener('abort', cancel, { once: true });

    try {

        await promise;
    } finally {

        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}

const MAX_MESSAGE = 500;

// Text that generated code can influence: one printable line, no host paths, bounded.
function plainText(text: string) {

    let line = text.slice(0, MAX_MESSAGE * 20);

    for (const root of [WORK_ROOT, REPOSITORY]) line = line.replaceAll(pathToFileURL(root).href, '').replaceAll(root, '');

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

// Bun's child_process ignores uid/gid, so the switch goes through util-linux setpriv, which
// also clears supplementary groups and blocks privilege gain. A missing setpriv fails closed.
function unprivileged() {

    const uid = Number(process.env.CAD_UID);

    const gid = Number(process.env.CAD_GID);

    if (process.getuid?.() !== 0 || !Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(gid) || gid <= 0) return undefined;

    return { uid, gid, wrap: ['--reuid=' + uid, '--regid=' + gid, '--clear-groups', '--no-new-privs'] };
}

// Node's heap limit does not cover buffers. When the container runs out of memory, Linux
// should stop the compiler and not the server. A system without this setting carries on.
const EXPENDABLE = ['-c', '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"', 'sh', 'setpriv'];

// The caller owns a compiler slot; it is free again when the process ends.
function startProcessRunner(signal?: AbortSignal) {

    let work: string;

    const user = unprivileged();

    try {

        signal?.throwIfAborted();
        work = mkdtempSync(WORK_ROOT + '.work-');

        if (user) chownSync(work, user.uid, user.gid);
    } catch (error) {

        release();
        throw error;
    }

    const started = performance.now();

    const { promise, resolve, reject } = Promise.withResolvers<unknown>();

    const node = process.execPath.endsWith('node') ? process.execPath : 'node';

    const child = execFile(
        user ? 'sh' : node,
        [...(user ? [...EXPENDABLE, ...user.wrap, node] : []), '--permission', ...readable(), '--allow-fs-write=' + work, '--max-old-space-size=320', RUNNER],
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

            release();
            rmSync(work, { recursive: true, force: true });

            if (error) {

                const seconds = (performance.now() - started) / 1000;

                reject(
                    new DesignFormatError(
                        error.code === 'ENOENT' ? 'CAD runner unavailable. Install Node.js 24.' : describeExit({ error, stderr, seconds, limit: TIME_LIMIT / 1000 }),
                    ),
                );

                return;
            }

            try {

                resolve(parseResult(stdout));
            } catch (failure) {

                reject(failure);
            }
        },
    );

    child.stdin?.on('error', () => reject(new DesignFormatError('Could not send this design to the CAD runner.')));

    return { input: child.stdin, result: promise };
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

        // A busy compiler skips the warmup; the real build waits for its turn.
        if (usesProcess() && !takeSlot()) return;

        let runner: Runner;

        try {

            runner = usesProcess() ? startProcessRunner(signal) : startContainer(signal);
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

    async function run(design: string, keys: string[], signal?: AbortSignal, step?: StepPart[]) {

        signal?.throwIfAborted();

        let runner = signal && waiting.get(signal);

        if (signal) waiting.delete(signal);

        if (!runner && usesProcess()) {

            await waitForSlot(signal);
            runner = startProcessRunner(signal);
        }

        runner ??= startContainer(signal);
        runner.input?.end(JSON.stringify({ design, keys, step }));

        return runner.result;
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

export async function compileDesign(runtime: CadRuntime, input: DesignSource, signal?: AbortSignal): Promise<CompiledDesign> {

    const { assembly, design } = validateSource(input);

    if (assembly.parts.length > 256) throw new DesignFormatError('CAD preview supports up to 256 parts.');

    const keys: string[] = [];

    for (const { geometry } of assembly.parts) {

        if (!keys.includes(geometry)) keys.push(geometry);
    }

    const raw = await runtime.run(design, keys, signal);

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
