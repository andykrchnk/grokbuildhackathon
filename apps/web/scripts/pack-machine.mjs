// Turns a design into the small file that the sign-in screen plays:
//
//   node scripts/pack-machine.mjs <design.json> <out.bin> [--detail 0.03] [--replay simulation.json --until 7]
//
// `design.json` is the `preview.json` of a project or the unpacked `assembly.json.gz` of an iteration.
// `--detail` is how far a simplified surface may lie from the original, in millimetres, and `--replay` adds the
// recorded motion of every part. `src/features/sign-in/model/machine-file.ts` describes and reads the format.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

/** Recorded poses kept per second. The simulation itself runs at 120. */
const RATE = 30;

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { detail: { type: 'string', default: '0.03' }, replay: { type: 'string' }, until: { type: 'string', default: '10' } },
});

const [source, target] = positionals;

if (!source || !target) throw new Error('Give the design and the file to write.');

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

const { parts } = read(source);

await MeshoptSimplifier.ready;

/** Every value as the difference from the one before it, which compresses to a fraction. */
function differences(values, stride) {
    const out = new Uint16Array(values.length);

    for (let lane = 0; lane < stride; lane++) {
        const count = values.length / stride;

        // One axis after the other: neighbours then differ little.
        for (let i = 0; i < count; i++) out[lane * count + i] = values[i * stride + lane] - (i ? values[(i - 1) * stride + lane] : 0);
    }

    return out;
}

function pack({ id, material, transform, mesh }) {
    const positions = new Float32Array(mesh.vertices.flatMap(({ x, y, z }) => [x, y, z]));
    const full = new Uint32Array(mesh.triangles.flat());
    const [index] = MeshoptSimplifier.simplify(full, positions, 3, 0, Number(values.detail) / 1000, ['ErrorAbsolute']);

    // Only the vertices that are left, in the order in which the triangles use them.
    const order = new Map();

    for (const vertex of index) if (!order.has(vertex)) order.set(vertex, order.size);

    if (order.size > 65_535) throw new Error(id + ' is too detailed for this format.');

    const min = [0, 1, 2].map((axis) => Math.min(...[...order.keys()].map((vertex) => positions[vertex * 3 + axis])));
    const max = [0, 1, 2].map((axis) => Math.max(...[...order.keys()].map((vertex) => positions[vertex * 3 + axis])));
    const size = Math.max(...max.map((value, axis) => value - min[axis]));
    const points = new Uint16Array(order.size * 3);

    for (const [vertex, place] of order) for (let axis = 0; axis < 3; axis++) points[place * 3 + axis] = Math.round(((positions[vertex * 3 + axis] - min[axis]) / size) * 65_535);

    console.log(id.padEnd(14), String(full.length / 3).padStart(6), '->', String(index.length / 3).padStart(6), 'triangles');

    return {
        head: { id, material, transform, min, size, vertices: order.size, triangles: index.length / 3 },
        data: [
            differences(points, 3),
            differences(
                Uint16Array.from(index, (vertex) => order.get(vertex)),
                1,
            ),
        ],
    };
}

function packReplay(path) {
    const { frames, config } = read(path);
    const step = Math.round(1 / RATE / config.timeStep);
    const kept = frames.filter((frame, i) => i % step === 0 && frame.step * config.timeStep <= Number(values.until));

    return {
        head: { rate: 1 / (step * config.timeStep), frames: kept.length },
        data: Float32Array.from(
            kept.flatMap(({ transforms }) =>
                parts.flatMap(({ id }) => {
                    const { position, rotation } = transforms[id];

                    return [position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w];
                }),
            ),
        ),
    };
}

const packed = parts.map(pack);
const replay = values.replay && packReplay(values.replay);

let head = JSON.stringify({ parts: packed.map((part) => part.head), replay: replay?.head });

// Numbers of four bytes have to start at a multiple of four.
head += ' '.repeat((4 - (Buffer.byteLength(head) % 4)) % 4);

const length = Buffer.byteLength(head);
const blocks = [Buffer.from(Uint32Array.of(length).buffer), Buffer.from(head)];

if (replay) blocks.push(Buffer.from(replay.data.buffer));

for (const { data } of packed) for (const block of data) blocks.push(Buffer.from(block.buffer));

const file = gzipSync(Buffer.concat(blocks), { level: 9 });

writeFileSync(target, file);
console.log(target, (file.length / 1000).toFixed(1) + ' kB');
