import type { Check } from './deadline.ts';

/** Triangles in view space: x right and y down in pixels, z towards the camera in pixels. */
export interface Soup {
    count: number;
    /** x, y, z per corner. */
    corners: Float32Array;
    /** Normal per corner in view space, y up. */
    normals: Float32Array;
    /** Index of the part each triangle belongs to. */
    owners: Uint16Array;
}

/** What the nearest surface at every pixel is. */
export interface Layer {
    width: number;
    height: number;
    /** Triangle index, or -1 for background. */
    triangle: Int32Array;
    depth: Float32Array;
}

export function createLayer(width: number, height: number): Layer {

    return { width, height, triangle: new Int32Array(width * height).fill(-1), depth: new Float32Array(width * height).fill(-Infinity) };
}

export function clearLayer(layer: Layer) {

    layer.triangle.fill(-1);
    layer.depth.fill(-Infinity);
}

// Coincident faces keep the first part drawn instead of flickering between two.
const DEPTH_BIAS = 0.01;

// Triangles reach this many pixels over their edges, which closes the seams between neighbours.
const SEAM = 2e-3;

// Rounding decides which way a thinner triangle faces. Its neighbours reach across from both sides.
const SLIVER = 3e-3;

/** Pixels to go over before asking for the time again. */
const PIXELS_PER_LOOK = 1e6;

/** Draws triangles from first up to end into the layer, keeping the nearest surface per pixel. */
export function rasterize({ corners }: Soup, layer: Layer, first: number, end: number, inverted: boolean, check: Check) {

    const { width, height, triangle, depth } = layer;

    let pixels = 0;

    check();

    for (let t = first; t < end; t++) {

        const o = t * 9;

        const ax = corners[o],
            ay = corners[o + 1],
            az = corners[o + 2];

        let bx = corners[o + 3],
            by = corners[o + 4],
            bz = corners[o + 5],
            cx = corners[o + 6],
            cy = corners[o + 7],
            cz = corners[o + 8];

        let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

        const longest = Math.max(Math.abs(bx - ax) + Math.abs(by - ay), Math.abs(cx - bx) + Math.abs(cy - by), Math.abs(ax - cx) + Math.abs(ay - cy));

        // Degenerate and edge-on triangles cover no pixel centre. NaN fails this test too.
        if (!(Math.abs(area) > SLIVER * longest)) continue;

        // Screen y points down, so counter-clockwise triangles have a negative area.
        const away = area > 0 !== inverted;

        if (area < 0) {

            [bx, by, bz, cx, cy, cz] = [cx, cy, cz, bx, by, bz];
            area = -area;
        }

        const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)),
            x1 = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5)),
            y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)),
            y1 = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));

        if (x0 > x1 || y0 > y1) continue;

        pixels += (x1 - x0 + 1) * (y1 - y0 + 1);

        if (pixels > PIXELS_PER_LOOK) {

            pixels = 0;
            check();
        }

        // Edge functions, positive inside, stepped along the row.
        const stepA = by - cy,
            stepB = cy - ay,
            stepC = ay - by;

        const slope = (stepA * az + stepB * bz + stepC * cz) / area;

        const riseA = cx - bx,
            riseB = ax - cx,
            riseC = bx - ax;

        const slackA = -SEAM * (Math.abs(stepA) + Math.abs(riseA)),
            slackB = -SEAM * (Math.abs(stepB) + Math.abs(riseB)),
            slackC = -SEAM * (Math.abs(stepC) + Math.abs(riseC));

        // Where a front and a back face meet in an outline, the front one is what the camera sees.
        const behind = away ? Math.min(4, 0.02 + 0.02 * (Math.abs(slope) + Math.abs((riseA * az + riseB * bz + riseC * cz) / area))) : 0;

        for (let y = y0; y <= y1; y++) {

            const px = x0 + 0.5,
                py = y + 0.5;

            let wa = riseA * (py - by) - (cy - by) * (px - bx),
                wb = riseB * (py - cy) - (ay - cy) * (px - cx),
                wc = riseC * (py - ay) - (by - ay) * (px - ax);

            let z = (wa * az + wb * bz + wc * cz) / area - behind;

            for (let i = y * width + x0, last = y * width + x1; i <= last; i++) {

                if (wa >= slackA && wb >= slackB && wc >= slackC && z > depth[i] + DEPTH_BIAS) {

                    depth[i] = z;
                    triangle[i] = t;
                }

                wa += stepA;
                wb += stepB;
                wc += stepC;
                z += slope;
            }
        }
    }
}

/** Interpolated unit normals towards the camera for every covered pixel. */
export function surfaceNormals({ corners, normals }: Soup, { width, height, triangle }: Layer, target: Float32Array) {

    for (let y = 0, i = 0; y < height; y++)
        for (let x = 0; x < width; x++, i++) {

            const t = triangle[i];

            if (t < 0) continue;

            const o = t * 9;

            const px = x + 0.5,
                py = y + 0.5;

            const ax = corners[o],
                ay = corners[o + 1],
                bx = corners[o + 3],
                by = corners[o + 4],
                cx = corners[o + 6],
                cy = corners[o + 7];

            const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

            const wa = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) / area,
                wb = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) / area,
                wc = 1 - wa - wb;

            const nx = wa * normals[o] + wb * normals[o + 3] + wc * normals[o + 6],
                ny = wa * normals[o + 1] + wb * normals[o + 4] + wc * normals[o + 7],
                nz = wa * normals[o + 2] + wb * normals[o + 5] + wc * normals[o + 8];

            const length = (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1) * (nz < 0 ? -1 : 1);

            target[i * 3] = nx / length;
            target[i * 3 + 1] = ny / length;
            target[i * 3 + 2] = nz / length;
        }
}

export const CREASE = 1;

export const OUTLINE = 2;

// Neighbouring surfaces that turn by more than 30° meet in a visible edge.
const CREASE_COS = Math.cos(Math.PI / 6);

/** Marks part outlines, occlusion edges and creases. owner is -1 for background. */
export function markEdges({ width, height, depth }: Layer, owner: Int32Array, normals: Float32Array, edges: Uint8Array) {

    edges.fill(0);

    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {

            const i = y * width + x;

            for (let side = 0; side < 2; side++) {

                if (side ? y + 1 >= height : x + 1 >= width) continue;

                const j = side ? i + width : i + 1;

                if (owner[i] !== owner[j]) {

                    edges[i] = OUTLINE;
                    edges[j] = OUTLINE;

                    continue;
                }

                if (owner[i] < 0) continue;

                const a = i * 3,
                    b = j * 3;

                if (normals[a] * normals[b] + normals[a + 1] * normals[b + 1] + normals[a + 2] * normals[b + 2] < CREASE_COS) {

                    edges[i] ||= CREASE;
                    edges[j] ||= CREASE;

                    continue;
                }

                // A step in depth that neither surface explains by its slope hides something behind it.
                const steep = Math.max(Math.abs(normals[a + side]) / (normals[a + 2] + 1e-3), Math.abs(normals[b + side]) / (normals[b + 2] + 1e-3));

                if (Math.abs(depth[i] - depth[j]) > 2.5 + 1.6 * steep) {

                    edges[i] = OUTLINE;
                    edges[j] = OUTLINE;
                }
            }
        }
}
