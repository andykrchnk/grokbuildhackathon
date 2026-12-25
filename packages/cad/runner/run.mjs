// Container entry point only. Never import generated code into the application process.
import { createRequire, registerHooks, isBuiltin } from 'node:module';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as replicad from 'replicad';
import { computeOnce } from './booleans.mjs';
import { measureExtent } from './extent.mjs';

const init = createRequire(import.meta.url)('replicad-opencascadejs');
// OpenCascade prints STEP writer statistics to stdout, which carries only the JSON result.
const oc = await (init.default ?? init)({ print: () => {} });
computeOnce(oc);
replicad.setOC(oc);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
if (!chunks.length) process.exit(0);
const { design, keys, rotations, step } = JSON.parse(Buffer.concat(chunks).toString());
// The Docker runner uses its tmpfs ./work; the process runner passes a fresh directory.
const file = resolve(join(process.env.CAD_WORK_DIR ?? './work', 'design.ts'));
await writeFile(file, design, { flag: 'wx' });
const url = pathToFileURL(file).href;

// OpenCascade throws without a message or a stack. Every replicad function and method the design
// can reach therefore records its name on the error, which also captures the caller's line.
const failures = new WeakMap();
Error.stackTraceLimit = 60;

function record(cause, name) {
    const native = cause instanceof WebAssembly.Exception || cause instanceof WebAssembly.RuntimeError || typeof cause === 'number';
    const error = native ? new Error('OpenCascade') : cause;
    let kind;
    try {
        if (cause instanceof WebAssembly.Exception) [kind] = oc.getExceptionMessage(cause);
    } catch {
        // The exception type is a bonus; the hints do not need it.
    }
    if (error instanceof Error) failures.set(error, { native, kind, ...failures.get(error), name });
    return error;
}

// NaN crashes or hangs OpenCascade far from the arithmetic that produced it.
function checkNumbers(name, args) {
    for (const [index, arg] of args.entries())
        for (const value of Array.isArray(arg) ? arg.flat() : [arg])
            if (typeof value === 'number' && !Number.isFinite(value))
                throw new Error(name + '() got ' + value + ' in argument ' + (index + 1) + '. Check the arithmetic before it');
}

function watch(name, target) {
    return new Proxy(target, {
        apply(fn, self, args) {
            try {
                checkNumbers(name, args);
                return Reflect.apply(fn, self, args);
            } catch (cause) {
                throw record(cause, name);
            }
        },
    });
}

const watched = new Set([Object.prototype, null]);
function watchClass(prototype) {
    for (let owner = prototype; !watched.has(owner); owner = Object.getPrototypeOf(owner)) {
        watched.add(owner);
        for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
            if (name === 'constructor' || name === 'delete' || !descriptor.configurable) continue;
            const key = descriptor.get ? 'get' : 'value';
            if (typeof descriptor[key] === 'function') Object.defineProperty(owner, name, { ...descriptor, [key]: watch(name, descriptor[key]) });
        }
    }
}

const api = {};
for (const [name, value] of Object.entries(replicad)) {
    const isClass = typeof value === 'function' && /^class\b/.test(Function.prototype.toString.call(value));
    if (isClass) watchClass(value.prototype);
    api[name] = typeof value === 'function' && !isClass ? watch(name, value) : value;
}

// Generated code gets geometry only: no Node built-ins (network, processes, files),
// no native bindings and no process object. The process runner adds Node's permission
// model (files, child processes, workers) and a separate user on top.
const output = process.stdout;
const progress = process.stderr;
const exit = process.exit.bind(process);
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === 'cad:replicad' || (specifier === 'replicad' && context.parentURL === url)) return { url: 'cad:replicad', format: 'module', shortCircuit: true };
        if (isBuiltin(specifier)) throw new Error('design.ts: only replicad is available');
        return next(specifier, context);
    },
    load(address, context, next) {
        if (address !== 'cad:replicad') return next(address, context);
        return { format: 'module', shortCircuit: true, source: 'export const { ' + Object.keys(api).join(', ') + ' } = globalThis.replicadApi;' };
    },
});
globalThis.replicadApi = api;
await import('cad:replicad');
delete globalThis.replicadApi;
for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'Worker', 'SharedWorker', 'BroadcastChannel', 'navigator']) delete globalThis[name];
for (const name of ['binding', '_linkedBinding', 'dlopen', 'getBuiltinModule', 'kill', 'chdir']) delete process[name];
delete globalThis.process;
// A stray console.log would corrupt the JSON result. Node's console also holds its output
// streams, and their class can open connections, so the design gets a plain object instead.
globalThis.console = Object.fromEntries(Object.keys(console).map((name) => [name, () => {}]));
// Second lock, should another route to a socket turn up.
const offline = () => {
    throw new Error('design.ts: only replicad is available');
};
Object.defineProperty(net.Socket.prototype, 'connect', { value: offline });
Object.defineProperty(net.Server.prototype, 'listen', { value: offline });

const hints = [
    [/^(fillet|chamfer|closeWithCustomCorner)$/, 'often a radius larger than its edge or wall. Use a smaller radius or select fewer edges'],
    [/^(fuse|cut|intersect|cutPlane|split|punchHole)$/, 'often a boolean of touching faces. Let the solids overlap by 0.1 mm or more'],
    [/^(shell|makeOffset|offset|draft)$/, 'often a wall thicker than the solid allows'],
    [/^(revolve|revolution)$/, 'often a profile that crosses the axis. Keep it on one side'],
    [/^(sweepSketch|genericSweep|loftWith|loft|complexExtrude|twistExtrude)$/, 'often a profile that crosses itself along the path'],
    [/^(make|draw|sketch|extrude|line|hLine|vLine|polarLine)/, 'often a zero, negative or missing dimension'],
    [/^/, 'often a fillet or chamfer larger than its edge, or a boolean of touching faces'],
];

// The line of design.ts and the reason in plain words. The host treats both as untrusted text.
function describe(error) {
    if (!(error instanceof Error)) return { text: 'threw ' + (typeof error === 'object' ? 'an object without a message' : String(error)) };
    const local = (text) => String(text).slice(0, 8000).replaceAll(url, 'design.ts').replaceAll(file, 'design.ts');
    const { name, native, kind } = failures.get(error) ?? {};
    const line = /design\.ts:(\d+)/.exec(local(error.stack ?? ''))?.[1];
    const text = local(error.message);
    const missing = /does not provide an export named '(\w+)'/.exec(text)?.[1];
    if (missing) return { line, text: 'replicad has no "' + missing + '"' + (/^[A-Z]/.test(missing) ? '. If it is a type, write import type' : '') };
    if (native) return { line, text: 'OpenCascade rejected ' + name + '()' + (kind ? ' [' + kind + ']' : '') + ', ' + hints.find(([pattern]) => pattern.test(name))[1] };
    if (/has been deleted/.test(text)) return { line, text: name + '() on a used-up shape. translate, rotate, mirror and scale consume their shape: call .clone() first' };
    if (/^(drawText|sketchText|textBlueprints|getFont)$/.test(name)) return { line, text: name + '() needs a font file and none is available. Draw the letters or leave them out' };
    // An error from inside replicad mentions its internals, so say which call led there.
    return { line, text: (name && !text.startsWith(name) ? name + '(): ' : '') + (error.name === 'Error' ? '' : error.name + ': ') + text };
}

// Every geometry must be a solid with a volume. Meshing a flat one can hang.
function check(shape, key) {
    const label = '"' + key + '" ';
    if (Array.isArray(shape)) throw new Error(label + 'is an array. Fuse its solids or use makeCompound');
    if (!(shape instanceof replicad.Shape)) {
        const flat = typeof shape.sketchOnPlane === 'function' || typeof shape.extrude === 'function';
        throw new Error(label + (flat ? 'is a 2D drawing or sketch. Extrude or revolve it into a solid' : 'is not a replicad solid'));
    }
    if (!shape.solids.length)
        throw new Error(label + (shape.faces.length ? 'is a surface, not a closed 3D solid' : 'is empty. A cut removed everything or an intersection found no overlap'));
    if (Math.abs(replicad.measureVolume(shape)) < 1e-6) throw new Error(label + 'has no volume. Check for a zero dimension or a profile that crosses itself');
}

/** The box around the exact solid in each rotation. Without it, the host measures the mesh. */
function measure(shape, result, tolerance, turns) {
    try {
        return turns.map(measureExtent(oc, shape.wrapped, result, tolerance));
    } catch {
        return undefined;
    }
}

function mesh(shape, key, turns = []) {
    // The host names this part if the build runs out of time.
    progress.write('meshing ' + key + '\n');
    try {
        const { width, height, depth } = shape.boundingBox;
        // 0.1 mm is finer than anyone sees on a part of several metres, and makes millions of triangles.
        const tolerance = Math.max(0.1, Math.max(width, height, depth) / 10000);
        const result = shape.mesh({ tolerance, angularTolerance: 0.18 });
        const { vertices, triangles } = result;
        if (triangles.length) return { vertices, triangles, boxes: measure(shape, result, tolerance, turns) };
    } catch (error) {
        throw new Error('"' + key + '" could not be meshed: ' + describe(error).text, { cause: error });
    }
    throw new Error('"' + key + '" could not be meshed: it has no faces');
}

async function build() {
    const module = await import(url);
    const solids = module.design();
    for (const key of keys) {
        if (solids[key]) continue;
        const present = Object.keys(solids).filter((name) => solids[name]);
        throw new Error('design() returned no "' + key + '"' + (present.length ? ' (it returned ' + present.join(', ') + ')' : ''));
    }
    for (const key of keys) check(solids[key], key);
    if (!step) return keys.map((key, i) => mesh(solids[key], key, rotations?.[i]));
    // STEP export: place every part where the assembly puts it (mm) and write one named, coloured assembly.
    const shapes = step.map(({ geometry, name, color, position, rotation }) => {
        let shape = solids[geometry].clone();
        const w = Math.min(1, Math.max(-1, rotation.w));
        const s = Math.sqrt(1 - w * w);
        if (s > 1e-9) shape = shape.rotate((2 * Math.acos(w) * 180) / Math.PI, [0, 0, 0], [rotation.x / s, rotation.y / s, rotation.z / s]);
        return { shape: shape.translate([position.x, position.y, position.z]), name, color };
    });
    const bytes = new Uint8Array(await replicad.exportSTEP(shapes, { unit: 'MM' }).arrayBuffer());
    return { step: Buffer.from(bytes).toString('base64') };
}

function failure(error) {
    try {
        const { line, text } = describe(error);
        return { error: 'design.ts' + (line ? ' line ' + line : '') + ': ' + text };
    } catch {
        return { error: 'design.ts: failed with an unreadable error' };
    }
}

const result = await build().catch(failure);
// Stop here, even if the design left timers behind.
output.write(JSON.stringify(result), () => exit(0));
