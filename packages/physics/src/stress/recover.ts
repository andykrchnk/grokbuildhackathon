import { modalStrain, nodalStrain, PIECES, solveSymmetric, SPLIT } from './element.ts';
import { eigen } from './surface.ts';
import { type Level, locate } from './system.ts';

import type { Skin } from './surface.ts';

const OCTANTS = 8;

/** Stress inside the part: eight places per cell, each in the middle of the material around it. */
export interface Field {
    at: Float64Array;
    /** xx, yy, zz, xy, yz, zx. */
    stress: Float64Array;
    /** Volume that each place stands for. Nothing when there is no material. */
    volume: Float64Array;
}

export function readField(level: Level, u: Float64Array): Field {

    const { grid, element, corners, matrices, matrixOf } = level;

    const { origin, size, counts, cells, fill } = grid;

    const total = cells.length * OCTANTS;

    const field = { at: new Float64Array(total * 3), stress: new Float64Array(total * 6), volume: new Float64Array(total) };

    const nodal = new Float64Array(24),
        modes = new Float64Array(9),
        b = new Float64Array(6 * 24),
        g = new Float64Array(6 * 9),
        strain = new Float64Array(6);

    const cellVolume = size[0] * size[1] * size[2];

    for (let c = 0; c < cells.length; c++) {

        const { recovery, modeMean } = matrices[matrixOf[c]];

        for (let n = 0; n < 8; n++) for (let k = 0; k < 3; k++) nodal[n * 3 + k] = u[corners[c * 8 + n] * 3 + k];

        for (let i = 0; i < 9; i++) {

            modes[i] = 0;

            for (let j = 0; j < 24; j++) modes[i] += recovery[i * 24 + j] * nodal[j];
        }

        const place = cells[c];

        const cell = [place % counts[0], Math.floor(place / counts[0]) % counts[1], Math.floor(place / (counts[0] * counts[1]))];

        for (let q = 0; q < OCTANTS; q++) {

            let sum = 0,
                x = 0,
                y = 0,
                z = 0;

            for (let i = 0; i < 8; i++) {

                const px = (q & 1) * 2 + (i & 1),
                    py = ((q >> 1) & 1) * 2 + ((i >> 1) & 1),
                    pz = ((q >> 2) & 1) * 2 + ((i >> 2) & 1);

                const share = fill[c * PIECES + px + SPLIT * (py + SPLIT * pz)];

                sum += share;
                x += share * ((2 * px + 1) / SPLIT - 1);
                y += share * ((2 * py + 1) / SPLIT - 1);
                z += share * ((2 * pz + 1) / SPLIT - 1);
            }

            const at = c * OCTANTS + q;

            if (!sum) continue;

            const local = [x / sum, y / sum, z / sum];

            field.volume[at] = (sum / 255 / PIECES) * cellVolume;

            for (let k = 0; k < 3; k++) field.at[at * 3 + k] = origin[k] + (cell[k] + (local[k] + 1) / 2) * size[k];

            nodalStrain(size, local[0], local[1], local[2], b);
            modalStrain(size, local[0], local[1], local[2], g);

            for (let i = 0; i < 6; i++) {

                strain[i] = 0;

                for (let j = 0; j < 24; j++) strain[i] += b[i * 24 + j] * nodal[j];

                for (let j = 0; j < 9; j++) strain[i] += (g[i * 9 + j] - modeMean[i * 9 + j]) * modes[j];
            }

            for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) field.stress[at * 6 + i] += element.elasticity[i * 6 + j] * strain[j];
        }
    }

    return field;
}

const TERMS = 10;

/** How far around a point the stress is read, in cells. */
const REACH = 1.7;

/**
 * Stress at points of the skin. A smooth curve is laid through the places inside the material
 * nearby and read at the skin, which is far better than the value of the nearest cell.
 */
export function stressAt(level: Level, field: Field, points: Float64Array, normals: Float64Array) {

    const { origin, size, counts, index } = level.grid;

    const count = points.length / 3;

    const out = new Float64Array(count * 6);

    const matrix = new Float64Array(TERMS * TERMS),
        right = new Float64Array(TERMS * 6),
        basis = new Float64Array(TERMS),
        gap = new Float64Array(3);

    for (let v = 0; v < count; v++) {

        const p = v * 3;

        const middle = [0, 1, 2].map((k) => (points[p + k] - origin[k]) / size[k]);

        for (let reach = REACH, samples = 0; samples < 4 && reach < 6; reach *= 1.5) {

            matrix.fill(0);
            right.fill(0);
            samples = 0;

            let total = 0;

            const low = middle.map((m) => Math.max(0, Math.floor(m - reach))),
                high = middle.map((m, k) => Math.min(counts[k] - 1, Math.floor(m + reach)));

            for (let z = low[2]; z <= high[2]; z++) {

                for (let y = low[1]; y <= high[1]; y++) {

                    for (let x = low[0]; x <= high[0]; x++) {

                        const cell = index[x + counts[0] * (y + counts[1] * z)];

                        if (cell < 0) continue;

                        for (let q = cell * OCTANTS; q < (cell + 1) * OCTANTS; q++) {

                            if (!field.volume[q]) continue;

                            let square = 0,
                                front = 0;

                            for (let k = 0; k < 3; k++) {

                                gap[k] = (field.at[q * 3 + k] - points[p + k]) / size[k];
                                square += gap[k] * gap[k];
                                front += gap[k] * normals[p + k];
                            }

                            const near = 1 - square / (reach * reach);

                            // Material across a slot is close by and has nothing to do with this skin.
                            if (near <= 0 || front > 0.6) continue;

                            const weight = near * near * field.volume[q];

                            samples++;
                            total += weight;

                            const [a, b, c] = gap;

                            basis[0] = 1;
                            basis[1] = a;
                            basis[2] = b;
                            basis[3] = c;
                            basis[4] = a * a;
                            basis[5] = b * b;
                            basis[6] = c * c;
                            basis[7] = a * b;
                            basis[8] = b * c;
                            basis[9] = c * a;

                            for (let i = 0; i < TERMS; i++) {

                                const scaled = weight * basis[i];

                                for (let j = 0; j <= i; j++) matrix[i * TERMS + j] += scaled * basis[j];

                                for (let k = 0; k < 6; k++) right[i * 6 + k] += scaled * field.stress[q * 6 + k];
                            }
                        }
                    }
                }
            }

            if (samples < 4) continue;

            // Where a wall is too thin to tell a curve from a line, a little weight keeps the curve flat.
            for (let i = 1; i < TERMS; i++) matrix[i * TERMS + i] += total * (i < 4 ? 1e-5 : 4e-3);

            for (let i = 0; i < TERMS; i++) for (let j = 0; j < i; j++) matrix[j * TERMS + i] = matrix[i * TERMS + j];

            solveSymmetric(matrix, TERMS, right, 6);

            for (let k = 0; k < 6; k++) out[v * 6 + k] = right[k];
        }
    }

    return out;
}

/** Takes away the stress that would pull on a skin that nothing touches. */
export function freeSkin(stress: Float64Array, v: number, n: ArrayLike<number>, at: number) {

    const s = v * 6;

    const [x, y, z] = [n[at], n[at + 1], n[at + 2]];

    const pull = [
        stress[s] * x + stress[s + 3] * y + stress[s + 5] * z,
        stress[s + 3] * x + stress[s + 1] * y + stress[s + 4] * z,
        stress[s + 5] * x + stress[s + 4] * y + stress[s + 2] * z,
    ];

    const straight = pull[0] * x + pull[1] * y + pull[2] * z;

    stress[s] -= 2 * pull[0] * x - straight * x * x;
    stress[s + 1] -= 2 * pull[1] * y - straight * y * y;
    stress[s + 2] -= 2 * pull[2] * z - straight * z * z;
    stress[s + 3] -= pull[0] * y + pull[1] * x - straight * x * y;
    stress[s + 4] -= pull[1] * z + pull[2] * y - straight * y * z;
    stress[s + 5] -= pull[2] * x + pull[0] * z - straight * z * x;
}

export function vonMises(stress: Float64Array, v: number) {

    const [a, b, c, d, e, f] = stress.subarray(v * 6, v * 6 + 6);

    return Math.sqrt(0.5 * ((a - b) ** 2 + (b - c) ** 2 + (c - a) ** 2) + 3 * (d * d + e * e + f * f));
}

/** The strongest pull and the strongest push at a point, in any direction. */
export function principal(stress: Float64Array, v: number) {

    const [a, b, c, d, e, f] = stress.subarray(v * 6, v * 6 + 6);

    const { values } = eigen([a, d, f, d, b, e, f, e, c]);

    return [Math.max(...values), Math.min(...values)] as const;
}

/** Displacement at the points of a skin. */
export function moveSkin(level: Level, u: Float64Array, { points, normals }: Pick<Skin, 'points' | 'normals'>) {

    const out = new Float64Array(points.length);

    const cells = new Int32Array(points.length / 3);

    for (let p = 0; p < points.length; p += 3) {

        const { cell, shape } = locate(level, points, p, normals);

        cells[p / 3] = cell;

        if (cell < 0) continue;

        for (let n = 0; n < 8; n++) {

            const node = level.corners[cell * 8 + n] * 3;

            for (let k = 0; k < 3; k++) out[p + k] += shape[n] * u[node + k];
        }
    }

    return { move: out, cells };
}
