/** Sub-cells along each edge of a grid cell. A cell knows its material to this detail. */
export const SPLIT = 4;

export const PIECES = SPLIT ** 3;

/** Integrals over one sub-cell, for a stiffness of 1. Matrices are row by row. */
interface Piece {
    /** Nodal stiffness, 24 × 24. */
    nodal: Float64Array;
    /** Nodal against bending modes, 24 × 9. */
    mixed: Float64Array;
    /** Bending modes, 9 × 9. */
    modes: Float64Array;
    /** Mean strain per nodal displacement, 6 × 24. */
    strain: Float64Array;
    /** Mean strain per bending mode, 6 × 9. */
    modeStrain: Float64Array;
    /** Share of the volume that each node carries. */
    share: Float64Array;
}

export interface Element {
    size: readonly [number, number, number];
    /** Stress from strain for a modulus of 1, 6 × 6. Order: xx, yy, zz, xy, yz, zx. */
    elasticity: Float64Array;
    pieces: Piece[];
    pieceVolume: number;
}

/** What a cell with some material in it gives to the equations. */
export interface CellMatrix {
    stiffness: Float64Array;
    /** Bending modes from nodal displacements, 9 × 24. */
    recovery: Float64Array;
    /** Mean strain of the bending modes, taken off so that they carry no mean stress, 6 × 9. */
    modeMean: Float64Array;
    /** Share of the volume per node, in mm³. */
    share: Float64Array;
    volume: number;
}

const GAUSS = 1 / Math.sqrt(3);

function elasticity(poisson: number) {

    const d = new Float64Array(36);

    const k = 1 / ((1 + poisson) * (1 - 2 * poisson));

    for (let i = 0; i < 3; i++) {

        for (let j = 0; j < 3; j++) d[i * 6 + j] = k * (i === j ? 1 - poisson : poisson);
        d[(i + 3) * 7] = 0.5 / (1 + poisson);
    }

    return d;
}

/** Strain per nodal displacement at a point of the cell, 6 × 24. Coordinates run from -1 to 1. */
export function nodalStrain([hx, hy, hz]: Element['size'], x: number, y: number, z: number, out: Float64Array) {

    out.fill(0);

    for (let n = 0; n < 8; n++) {

        const sx = n & 1 ? 1 : -1,
            sy = n & 2 ? 1 : -1,
            sz = n & 4 ? 1 : -1;

        const dx = (sx * (1 + sy * y) * (1 + sz * z)) / (4 * hx),
            dy = (sy * (1 + sx * x) * (1 + sz * z)) / (4 * hy),
            dz = (sz * (1 + sx * x) * (1 + sy * y)) / (4 * hz);

        fillStrain(out, 24, n * 3, dx, dy, dz);
    }

    return out;
}

/** Strain per bending mode at a point of the cell, 6 × 9. The modes let one cell bend like a beam. */
export function modalStrain([hx, hy, hz]: Element['size'], x: number, y: number, z: number, out: Float64Array) {

    out.fill(0);
    fillStrain(out, 9, 0, (-4 * x) / hx, 0, 0);
    fillStrain(out, 9, 3, 0, (-4 * y) / hy, 0);
    fillStrain(out, 9, 6, 0, 0, (-4 * z) / hz);

    return out;
}

function fillStrain(out: Float64Array, width: number, at: number, dx: number, dy: number, dz: number) {

    out[at] = dx;
    out[width + at + 1] = dy;
    out[2 * width + at + 2] = dz;
    out[3 * width + at] = dy;
    out[3 * width + at + 1] = dx;
    out[4 * width + at + 1] = dz;
    out[4 * width + at + 2] = dy;
    out[5 * width + at] = dz;
    out[5 * width + at + 2] = dx;
}

/** Adds `weight · aᵀ D b` to out, for strain matrices with `m` and `n` columns. */
function addProduct(out: Float64Array, a: Float64Array, m: number, d: Float64Array, b: Float64Array, n: number, weight: number) {

    const stress = new Float64Array(6 * n);

    for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) if (d[i * 6 + k]) for (let j = 0; j < n; j++) stress[i * n + j] += d[i * 6 + k] * b[k * n + j];

    for (let k = 0; k < 6; k++) {

        for (let i = 0; i < m; i++) {

            const left = a[k * m + i] * weight;

            if (left) for (let j = 0; j < n; j++) out[i * n + j] += left * stress[k * n + j];
        }
    }
}

/** A brick with eight nodes and the bending modes of Wilson and Taylor, cut into sub-cells. */
export function createElement(size: Element['size'], poisson: number): Element {

    const d = elasticity(poisson);

    const pieceVolume = (size[0] * size[1] * size[2]) / PIECES;

    const b = new Float64Array(6 * 24),
        g = new Float64Array(6 * 9);

    const pieces = Array.from({ length: PIECES }, (_, index): Piece => {

        const middle = [index % SPLIT, Math.floor(index / SPLIT) % SPLIT, Math.floor(index / SPLIT ** 2)].map((i) => (2 * i + 1) / SPLIT - 1);

        const piece = {
            nodal: new Float64Array(576),
            mixed: new Float64Array(24 * 9),
            modes: new Float64Array(81),
            strain: new Float64Array(6 * 24),
            modeStrain: new Float64Array(6 * 9),
            share: new Float64Array(8),
        };

        for (let q = 0; q < 8; q++) {

            const x = middle[0] + (q & 1 ? GAUSS : -GAUSS) / SPLIT,
                y = middle[1] + (q & 2 ? GAUSS : -GAUSS) / SPLIT,
                z = middle[2] + (q & 4 ? GAUSS : -GAUSS) / SPLIT;

            const weight = pieceVolume / 8;

            nodalStrain(size, x, y, z, b);
            modalStrain(size, x, y, z, g);
            addProduct(piece.nodal, b, 24, d, b, 24, weight);
            addProduct(piece.mixed, b, 24, d, g, 9, weight);
            addProduct(piece.modes, g, 9, d, g, 9, weight);
            b.forEach((value, i) => (piece.strain[i] += value * weight));
            g.forEach((value, i) => (piece.modeStrain[i] += value * weight));

            for (let n = 0; n < 8; n++) piece.share[n] += (weight * (1 + (n & 1 ? x : -x)) * (1 + (n & 2 ? y : -y)) * (1 + (n & 4 ? z : -z))) / 8;
        }

        return piece;
    });

    return { size, elasticity: d, pieces, pieceVolume };
}

// A cell that is almost empty still needs some stiffness, or its nodes would float.
const FLOOR = 1e-6;

/** The matrix of a cell, from how full each of its sub-cells is. The bending modes are solved for on the spot. */
export function cellMatrix(element: Element, fill: ArrayLike<number>, from = 0): CellMatrix {

    const nodal = new Float64Array(576),
        mixed = new Float64Array(24 * 9),
        modes = new Float64Array(81),
        strain = new Float64Array(6 * 24),
        modeStrain = new Float64Array(6 * 9),
        share = new Float64Array(8);

    let full = 0;

    element.pieces.forEach((piece, index) => {

        const part = fill[from + index];

        const weight = part + FLOOR;

        full += part;

        for (let i = 0; i < 576; i++) nodal[i] += weight * piece.nodal[i];

        for (let i = 0; i < 216; i++) mixed[i] += weight * piece.mixed[i];

        for (let i = 0; i < 81; i++) modes[i] += weight * piece.modes[i];

        for (let i = 0; i < 144; i++) strain[i] += weight * piece.strain[i];

        for (let i = 0; i < 54; i++) modeStrain[i] += weight * piece.modeStrain[i];

        for (let i = 0; i < 8; i++) share[i] += part * piece.share[i];
    });

    const volume = (full + FLOOR * PIECES) * element.pieceVolume;

    const modeMean = modeStrain.map((value) => value / volume);

    addProduct(mixed, strain, 24, element.elasticity, modeMean, 9, -1);
    addProduct(modes, modeStrain, 9, element.elasticity, modeMean, 9, -1);

    // Solves modes · recovery = -mixedᵀ, then folds the modes into the nodes.
    const recovery = new Float64Array(9 * 24);

    for (let i = 0; i < 9; i++) for (let j = 0; j < 24; j++) recovery[i * 24 + j] = -mixed[j * 9 + i];

    solveSymmetric(modes, 9, recovery, 24);

    for (let i = 0; i < 24; i++) for (let k = 0; k < 9; k++) if (mixed[i * 9 + k]) for (let j = 0; j < 24; j++) nodal[i * 24 + j] += mixed[i * 9 + k] * recovery[k * 24 + j];

    return { stiffness: nodal, recovery, modeMean, share, volume: full * element.pieceVolume };
}

/** Solves a small positive system in place by Cholesky, for `width` right-hand sides. */
export function solveSymmetric(a: Float64Array, n: number, b: Float64Array, width: number) {

    let trace = 0;

    for (let i = 0; i < n; i++) trace += a[i * n + i];

    for (let i = 0; i < n; i++) a[i * n + i] += trace * 1e-10;

    for (let j = 0; j < n; j++) {

        for (let k = 0; k < j; k++) for (let i = j; i < n; i++) a[i * n + j] -= a[i * n + k] * a[j * n + k];

        const pivot = Math.sqrt(Math.max(a[j * n + j], trace * 1e-14, 1e-300));

        for (let i = j; i < n; i++) a[i * n + j] /= pivot;
        a[j * n + j] = pivot;
    }

    for (let c = 0; c < width; c++) {

        for (let i = 0; i < n; i++) {

            let sum = b[i * width + c];

            for (let k = 0; k < i; k++) sum -= a[i * n + k] * b[k * width + c];
            b[i * width + c] = sum / a[i * n + i];
        }

        for (let i = n - 1; i >= 0; i--) {

            let sum = b[i * width + c];

            for (let k = i + 1; k < n; k++) sum -= a[k * n + i] * b[k * width + c];
            b[i * width + c] = sum / a[i * n + i];
        }
    }
}
