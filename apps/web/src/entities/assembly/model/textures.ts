import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three';

// Two small tiling textures made in code feed every surface. Mipmaps average them with
// distance, so relief and grain fade instead of shimmering.
const SIZE = 256;

function random(seed: number) {

    return () => {

        seed = (seed + 0x6d2b79f5) | 0;

        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);

        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Tiling value noise: octaves of a smooth random lattice, from 0 to 1. */
function clouds(cells: number, octaves: number, seed: number) {

    const out = new Float32Array(SIZE * SIZE);

    let weight = 1,
        total = 0;

    for (let octave = 0; octave < octaves; octave++, cells *= 2, weight /= 2) {

        const next = random(seed + octave * 101);

        const lattice = Float32Array.from({ length: cells * cells }, next);

        const step = cells / SIZE;

        for (let y = 0; y < SIZE; y++) {

            const gy = Math.floor(y * step),
                fy = y * step - gy,
                sy = fy * fy * (3 - 2 * fy);

            const row = (gy % cells) * cells,
                below = ((gy + 1) % cells) * cells;

            for (let x = 0; x < SIZE; x++) {

                const gx = Math.floor(x * step),
                    fx = x * step - gx,
                    sx = fx * fx * (3 - 2 * fx);

                const right = (gx + 1) % cells;

                const top = lattice[row + gx] + (lattice[row + right] - lattice[row + gx]) * sx,
                    bottom = lattice[below + gx] + (lattice[below + right] - lattice[below + gx]) * sx;

                out[y * SIZE + x] += weight * (top + (bottom - top) * sy);
            }
        }

        total += weight;
    }

    return normalize(out.map((value) => value / total));
}

/** Tiling rounded cells: high in the middle of each cell, low along its border. */
function cells(count: number, seed: number) {

    const next = random(seed);

    const points = Float32Array.from({ length: count * count * 2 }, () => 0.15 + 0.7 * next());

    const out = new Float32Array(SIZE * SIZE);

    for (let y = 0; y < SIZE; y++) {

        for (let x = 0; x < SIZE; x++) {

            const px = (x / SIZE) * count,
                py = (y / SIZE) * count;

            const cx = Math.floor(px),
                cy = Math.floor(py);

            let near = 9,
                second = 9;

            for (let j = -1; j <= 1; j++) {

                for (let i = -1; i <= 1; i++) {

                    const k = (((cy + j + count) % count) * count + ((cx + i + count) % count)) * 2;

                    const distance = Math.hypot(cx + i + points[k] - px, cy + j + points[k + 1] - py);

                    if (distance < near) {

                        second = near;
                        near = distance;
                    } else if (distance < second) second = distance;
                }
            }

            out[y * SIZE + x] = Math.min(1, (second - near) * 1.6);
        }
    }

    return out;
}

/** Tiling scattered pits: 1 in the middle of a pit, 0 on the surface around it. */
function pits(count: number, seed: number) {

    const next = random(seed);

    const out = new Float32Array(SIZE * SIZE);

    for (let i = 0; i < count; i++) {

        const x = next() * SIZE,
            y = next() * SIZE,
            // Many small ones, few large ones.
            radius = 1.3 + 3.4 * next() ** 4;

        for (let py = Math.floor(y - radius); py <= y + radius; py++) {

            for (let px = Math.floor(x - radius); px <= x + radius; px++) {

                const k = ((py + SIZE) % SIZE) * SIZE + ((px + SIZE) % SIZE);

                out[k] = Math.max(out[k], 1 - (Math.hypot(px - x, py - y) / radius) ** 2);
            }
        }
    }

    return out;
}

function normalize(values: Float32Array) {

    let low = Infinity,
        high = -Infinity;

    for (const value of values) {

        if (value < low) low = value;

        if (value > high) high = value;
    }

    return values.map((value) => (value - low) / (high - low));
}

function texture(channels: (index: number) => [number, number, number, number]) {

    const data = new Uint8Array(SIZE * SIZE * 4);

    for (let i = 0; i < SIZE * SIZE; i++) {

        const value = channels(i);

        for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, value[c])) * 255);
    }

    const result = new DataTexture(data, SIZE, SIZE, RGBAFormat);

    result.wrapS = result.wrapT = RepeatWrapping;
    result.magFilter = LinearFilter;
    result.minFilter = LinearMipmapLinearFilter;
    result.generateMipmaps = true;
    result.anisotropy = 4;
    result.needsUpdate = true;

    return result;
}

/** Slope of a height field in both directions, centred on 0.5. */
function slope(height: Float32Array, strength: number) {

    const at = (x: number, y: number) => height[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)];

    return (index: number): [number, number] => {

        const x = index % SIZE,
            y = Math.floor(index / SIZE);

        return [0.5 + (at(x + 1, y) - at(x - 1, y)) * strength, 0.5 + (at(x, y + 1) - at(x, y - 1)) * strength];
    };
}

/**
 * `noise`: soft clouds, fine grain, scattered pits and rounded cells.
 * `relief`: the slopes of a sandy surface (xy) and of moulded pebbles (zw).
 */
export function createTextures() {

    const soft = clouds(4, 4, 11);

    const pitted = pits(150, 47);

    const fine = clouds(64, 2, 83);

    const pebbles = cells(20, 5);

    const sand = clouds(32, 3, 29);

    const sandy = slope(sand, 1.1);

    const pebbly = slope(pebbles, 1.4);

    return {
        noise: texture((i) => [soft[i], fine[i], pitted[i], pebbles[i]]),
        relief: texture((i) => [...sandy(i), ...pebbly(i)]),
    };
}
