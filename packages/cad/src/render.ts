import { DesignFormatError, materialPresets, type CompiledDesign, type DesignPreview, type MeshData, type Transform } from '@repo/types';

import { createCheck, type Check } from './deadline.ts';
import { eachTextPixel, TEXT_HEIGHT, textWidth } from './font.ts';
import { cornerNormals, flatten, place, placement, type FlatMesh } from './mesh.ts';
import { encodePNG } from './png.ts';
import { clearLayer, CREASE, createLayer, markEdges, OUTLINE, rasterize, surfaceNormals, type Layer, type Soup } from './raster.ts';

export type RenderView = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export interface RenderOptions {
    /** One cell each, at most 6. Defaults to front and iso, or to the view that faces the section. */
    views?: RenderView[];
    /** Part IDs to frame. Every other part becomes a faint ghost. */
    parts?: string[];
    /** Cuts the model in world millimetres and removes the half towards the camera. */
    section?: { axis: 'x' | 'y' | 'z'; atMm: number };
    colors?: 'material' | 'parts';
    /** World transforms by part ID: one cell per pose in time order, from the first view. */
    poses?: Record<string, Transform>[];
    /** Gives up after this many milliseconds. Default 5000. */
    maxMs?: number;
}

export interface RenderedSheet {
    png: Uint8Array;
    width: number;
    height: number;
    legend: { partId: string; color: string }[];
}

type Point3 = readonly [number, number, number];

type Color = readonly [number, number, number];

/** Screen right, screen up and the direction towards the camera, in world axes. */
interface Camera {
    right: Point3;
    up: Point3;
    toward: Point3;
}

function isometric(): Camera {

    // Turned a little less than a true isometric view, so the front stays the main face.
    const turn = (38 * Math.PI) / 180,
        tilt = (30 * Math.PI) / 180;

    const [s, c, t, u] = [Math.sin(turn), Math.cos(turn), Math.sin(tilt), Math.cos(tilt)];

    return { right: [c, 0, -s], up: [-s * t, u, -c * t], toward: [s * u, t, c * u] };
}

const cameras: Record<RenderView, Camera> = {
    iso: isometric(),
    front: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1] },
    back: { right: [-1, 0, 0], up: [0, 1, 0], toward: [0, 0, -1] },
    right: { right: [0, 0, -1], up: [0, 1, 0], toward: [1, 0, 0] },
    left: { right: [0, 0, 1], up: [0, 1, 0], toward: [-1, 0, 0] },
    top: { right: [1, 0, 0], up: [0, 0, -1], toward: [0, 1, 0] },
    bottom: { right: [1, 0, 0], up: [0, 0, 1], toward: [0, -1, 0] },
};

const facing = { x: 'right', y: 'top', z: 'front' } as const satisfies Record<'x' | 'y' | 'z', RenderView>;

const axes = ['x', 'y', 'z'] as const;

const MAX_VIEWS = 6;

const MAX_POSES = 12;

const MAX_LABELS = 12;

/** Nobody else is answered while this thread draws. Large but ordinary designs take a tenth of this. */
const MAX_MS = 5000;

/** Hi-res pixels per sheet pixel in each direction. */
const SAMPLES = 2;

const BACKGROUND: Color = [246, 247, 249];

const FRAME: Color = [214, 218, 224];

const INK: Color = [32, 36, 44];

const OVERLAP: Color = [226, 48, 48];

const GHOST: Color = [128, 140, 156];

const NEUTRAL = '#bac6d5';

const axisColors: Record<(typeof axes)[number], Color> = { x: [208, 52, 44], y: [36, 138, 61], z: [38, 92, 210] };

const partColors = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#edc948', '#3fb0ac', '#ff9da7', '#9c755f', '#8cd17d', '#6b6ecf', '#d37295'];

function parseColor(hex: string): Color {

    const value = Number.parseInt(hex.slice(1), 16);

    return [value >> 16, (value >> 8) & 255, value & 255];
}

const toHex = (color: Color) => '#' + color.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');

const mix = (a: Color, b: Color, amount: number): Color => [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];

const luminance = ([r, g, b]: Color) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;

// More parts than palette entries: spread hues by the golden angle.
function partColor(index: number): Color {

    if (index < partColors.length) return parseColor(partColors[index]);

    const hue = (index * 137.508) % 360,
        light = index % 2 ? 0.62 : 0.48;

    const channel = (offset: number) => {

        const k = (offset + hue / 30) % 12;

        return 255 * (light - 0.55 * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };

    return [channel(0), channel(8), channel(4)];
}

function materialColor({ name, color }: { name: string; color?: string }): Color {

    const preset = materialPresets.find((entry) => entry.name.toLowerCase() === name.trim().toLowerCase());

    const parsed = parseColor(color ?? preset?.color ?? NEUTRAL);

    // Rubber and carbon would hide their own shape in black, white plastic would vanish in the background.
    const light = luminance(parsed);

    if (light < 0.3) return mix(parsed, [150, 156, 168], (0.3 - light) * 1.6);

    return light > 0.86 ? mix(parsed, [120, 128, 140], (light - 0.86) * 1.8) : parsed;
}

interface Shape {
    mesh: FlatMesh;
    normals: Float32Array;
}

interface RenderPart {
    index: number;
    id: string;
    color: Color;
    ghost: boolean;
    shape: Shape;
    transform: Transform;
}

interface Cut {
    axis: 0 | 1 | 2;
    at: number;
}

/** One cell's triangles by part, in camera axes and millimetres until fit() scales them. */
interface Scene extends Soup {
    ranges: { part: RenderPart; first: number; end: number }[];
}

function buildScene(parts: RenderPart[], camera: Camera, pose: Record<string, Transform> | undefined, cut: Cut | undefined): Scene {

    const total = parts.reduce((sum, { shape }) => sum + shape.mesh.faces.length / 3, 0);

    // Clipping turns one triangle into two at most.
    const capacity = cut ? total * 2 : total;

    const soup: Scene = { count: 0, corners: new Float32Array(capacity * 9), normals: new Float32Array(capacity * 9), owners: new Uint16Array(capacity), ranges: [] };

    // Keep the half behind the plane as this camera sees it.
    const side = cut && camera.toward[cut.axis] < -1e-6 ? -1 : 1;

    for (const part of parts) {

        const { mesh, normals } = part.shape;

        const matrix = placement((pose && Object.hasOwn(pose, part.id) && pose[part.id]) || part.transform);

        const world = place(mesh.points, matrix);

        const first = soup.count;

        const polygon: number[][] = [];

        for (let corner = 0; corner < mesh.faces.length; corner += 3) {

            polygon.length = 0;

            for (let k = 0; k < 3; k++) {

                const v = mesh.faces[corner + k] * 3,
                    n = (corner + k) * 3;

                const nx = normals[n],
                    ny = normals[n + 1],
                    nz = normals[n + 2];

                polygon.push([
                    world[v],
                    world[v + 1],
                    world[v + 2],
                    (matrix[0] * nx + matrix[1] * ny + matrix[2] * nz) / 1000,
                    (matrix[4] * nx + matrix[5] * ny + matrix[6] * nz) / 1000,
                    (matrix[8] * nx + matrix[9] * ny + matrix[10] * nz) / 1000,
                ]);
            }

            const kept = cut ? clip(polygon, cut, side) : polygon;

            for (let k = 2; k < kept.length; k++) {

                const at = soup.count++ * 9;

                [kept[0], kept[k - 1], kept[k]].forEach((p, c) => {

                    for (let row = 0; row < 3; row++) {

                        const axis = row === 0 ? camera.right : row === 1 ? camera.up : camera.toward;

                        soup.corners[at + c * 3 + row] = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
                        soup.normals[at + c * 3 + row] = p[3] * axis[0] + p[4] * axis[1] + p[5] * axis[2];
                    }
                });
                soup.owners[at / 9] = part.index;
            }
        }

        soup.ranges.push({ part, first, end: soup.count });
    }

    return soup;
}

// Sutherland-Hodgman against one axis-aligned plane.
function clip(polygon: number[][], { axis, at }: Cut, side: number) {

    const kept: number[][] = [];

    polygon.forEach((p, i) => {

        const q = polygon[(i + 1) % polygon.length];

        const dp = side * (at - p[axis]),
            dq = side * (at - q[axis]);

        if (dp >= 0) kept.push(p);

        if (dp >= 0 !== dq >= 0) {

            const s = dp / (dp - dq);

            kept.push(p.map((value, k) => value + (q[k] - value) * s));
        }
    });

    return kept;
}

interface Bounds {
    min: [number, number];
    max: [number, number];
}

function growBounds(bounds: Bounds, { corners, ranges }: Scene) {

    for (const { part, first, end } of ranges) {

        if (part.ghost) continue;

        for (let i = first * 9; i < end * 9; i += 3)
            for (let k = 0; k < 2; k++) {

                bounds.min[k] = Math.min(bounds.min[k], corners[i + k]);
                bounds.max[k] = Math.max(bounds.max[k], corners[i + k]);
            }
    }
}

interface Cell {
    width: number;
    height: number;
}

/** Sheet pixels per millimetre and the camera-plane point in the middle of the cell. */
interface Fit {
    scale: number;
    x: number;
    y: number;
}

const PADDING = { side: 18, top: 28, bottom: 46 };

function fitBounds({ min, max }: Bounds, cell: Cell): Fit {

    const width = Math.max(max[0] - min[0], 1e-3),
        height = Math.max(max[1] - min[1], 1e-3);

    return {
        scale: Math.min((cell.width - PADDING.side * 2) / width, (cell.height - PADDING.top - PADDING.bottom) / height),
        x: (min[0] + max[0]) / 2,
        y: (min[1] + max[1]) / 2,
    };
}

function toPixels(scene: Scene, cell: Cell, fit: Fit) {

    const k = fit.scale * SAMPLES;

    const cx = (cell.width / 2) * SAMPLES,
        cy = ((PADDING.top + cell.height - PADDING.bottom) / 2) * SAMPLES;

    for (let i = 0; i < scene.count * 9; i += 3) {

        scene.corners[i] = cx + (scene.corners[i] - fit.x) * k;
        scene.corners[i + 1] = cy - (scene.corners[i + 1] - fit.y) * k;
        scene.corners[i + 2] *= k;
    }

    return { k, cx, cy };
}

const unit = (x: number, y: number, z: number) => {

    const length = Math.hypot(x, y, z);

    return [x / length, y / length, z / length] as const;
};

// Lights travel with the camera, so the back of a model is as readable as its front.
const key = unit(-0.5, 0.5, 0.75);

const fill = unit(0.8, 0.1, 0.45);

function brightness(x: number, y: number, z: number) {

    const direct = Math.max(0, x * key[0] + y * key[1] + z * key[2]),
        soft = Math.max(0, x * fill[0] + y * fill[1] + z * fill[2]);

    return 0.53 + 0.46 * direct + 0.12 * soft + 0.07 * y;
}

/** Owner codes above any part index mark cut material. */
const CAP = 1 << 16;

const CLASH = 1 << 17;

interface Buffers {
    main: Layer;
    ghost: Layer;
    part: Layer;
    owner: Int32Array;
    ghostOwner: Int32Array;
    normals: Float32Array;
    edges: Uint8Array;
    ghostEdges: Uint8Array;
}

function createBuffers({ width, height }: Cell): Buffers {

    const w = width * SAMPLES,
        h = height * SAMPLES;

    return {
        main: createLayer(w, h),
        ghost: createLayer(w, h),
        part: createLayer(w, h),
        owner: new Int32Array(w * h),
        ghostOwner: new Int32Array(w * h),
        normals: new Float32Array(w * h * 3),
        edges: new Uint8Array(w * h),
        ghostEdges: new Uint8Array(w * h),
    };
}

function readOwners({ owners }: Soup, { triangle }: Layer, target: Int32Array) {

    for (let i = 0; i < triangle.length; i++) target[i] = triangle[i] < 0 ? -1 : owners[triangle[i]];
}

// Where a cut solid shows its inner side first, the sight line entered through the plane: that
// pixel is cut material. Two solids claiming the same pixel overlap there.
function drawCut(scene: Scene, { main, part, owner }: Buffers, camera: Camera, cut: Cut, pixels: { k: number; cx: number; cy: number }, fit: Fit, check: Check) {

    const toward = camera.toward[cut.axis];

    const visible = Math.abs(toward) > 1e-6;

    owner.fill(-1);

    for (const { part: item, first, end } of scene.ranges) {

        if (item.ghost || first === end) continue;

        let x0 = part.width,
            x1 = -1,
            y0 = part.height,
            y1 = -1;

        for (let i = first * 9; i < end * 9; i += 3) {

            x0 = Math.min(x0, scene.corners[i]);
            x1 = Math.max(x1, scene.corners[i]);
            y0 = Math.min(y0, scene.corners[i + 1]);
            y1 = Math.max(y1, scene.corners[i + 1]);
        }

        x0 = Math.max(0, Math.floor(x0) - 1);
        x1 = Math.min(part.width - 1, Math.ceil(x1) + 1);
        y0 = Math.max(0, Math.floor(y0) - 1);
        y1 = Math.min(part.height - 1, Math.ceil(y1) + 1);

        for (let y = y0; y <= y1; y++) {

            part.triangle.fill(-1, y * part.width + x0, y * part.width + x1 + 1);
            part.depth.fill(-Infinity, y * part.width + x0, y * part.width + x1 + 1);
        }

        rasterize(scene, part, first, end, item.shape.mesh.inverted, check);

        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {

                const i = y * part.width + x;

                const t = part.triangle[i];

                if (t < 0) continue;

                const o = t * 9;

                const { corners } = scene;

                // Screen y points down, so counter-clockwise triangles have a negative area.
                const area = (corners[o + 3] - corners[o]) * (corners[o + 7] - corners[o + 1]) - (corners[o + 4] - corners[o + 1]) * (corners[o + 6] - corners[o]);

                const inside = visible && item.shape.mesh.closed && area > 0 !== item.shape.mesh.inverted;

                let z = part.depth[i];

                if (inside) {

                    const u = (x + 0.5 - pixels.cx) / pixels.k + fit.x,
                        v = (pixels.cy - y - 0.5) / pixels.k + fit.y;

                    z = ((cut.at - camera.right[cut.axis] * u - camera.up[cut.axis] * v) / toward) * pixels.k;

                    if (owner[i] >= CAP) {

                        owner[i] = CLASH;

                        continue;
                    }
                }

                if (z <= main.depth[i] + (inside ? -0.5 : 0.01)) continue;
                main.depth[i] = z;
                main.triangle[i] = t;
                owner[i] = inside ? CAP + item.index : item.index;
            }
    }
}

/** Where a part shows in a cell: number of sheet pixels and a point well inside them. */
interface Spot {
    count: number;
    x: number;
    y: number;
}

interface CellImage {
    rgb: Float32Array;
    spots: Map<number, Spot>;
    clash: number;
}

const GRID = 4;

// The centre of a ring or a bracket often lies on another part. Labels start from the deepest point
// of the visible area instead, which is the centre again for a simple shape.
function moveInside(spots: Map<number, Spot>, owner: Int32Array, width: number, height: number) {

    const step = GRID * SAMPLES;

    const columns = Math.floor(width / step),
        rows = Math.floor(height / step);

    const codes = new Int32Array(columns * rows),
        depth = new Float32Array(columns * rows);

    for (let i = 0; i < codes.length; i++) {

        const code = owner[(Math.floor(i / columns) * step + step / 2) * width + (i % columns) * step + step / 2];

        codes[i] = code >= CAP ? code - CAP : code;
    }

    // Distance to the nearest foreign grid point: one pass from each corner of the cell.
    for (const side of [-1, 1])
        for (let n = 0; n < codes.length; n++) {

            const i = side < 0 ? n : codes.length - 1 - n;

            const x = i % columns,
                y = Math.floor(i / columns);

            const reach = (dx: number, dy: number, cost: number) => {

                const inside = x + dx >= 0 && x + dx < columns && y + dy >= 0 && y + dy < rows;

                const j = i + dy * columns + dx;

                return inside && codes[j] === codes[i] ? depth[j] + cost : 1;
            };

            const nearest = Math.min(reach(side, 0, 1), reach(0, side, 1), reach(side, side, Math.SQRT2), reach(-side, side, Math.SQRT2));

            depth[i] = side < 0 ? nearest : Math.min(depth[i], nearest);
        }

    const best = new Map<number, { score: number; x: number; y: number }>();

    for (let i = 0; i < codes.length; i++) {

        const spot = spots.get(codes[i]);

        if (!spot) continue;

        const x = (i % columns) * GRID + GRID / 2,
            y = Math.floor(i / columns) * GRID + GRID / 2;

        // Deep enough for the text is enough. After that the centre counts.
        const score = Math.min(depth[i], 5) - Math.hypot(x - spot.x, y - spot.y) / 60;

        if (score > (best.get(codes[i])?.score ?? -Infinity)) best.set(codes[i], { score, x, y });
    }

    for (const [index, { x, y }] of best) Object.assign(spots.get(index)!, { x, y });
}

function paintCell(
    scene: Scene,
    buffers: Buffers,
    parts: RenderPart[],
    camera: Camera,
    cut: Cut | undefined,
    pixels: { k: number; cx: number; cy: number },
    fit: Fit,
    check: Check,
): CellImage {

    const { main, ghost, owner, ghostOwner, normals, edges, ghostEdges } = buffers;

    const { width, height } = main;

    clearLayer(main);

    if (cut) drawCut(scene, buffers, camera, cut, pixels, fit, check);
    else {

        for (const { part, first, end } of scene.ranges) if (!part.ghost) rasterize(scene, main, first, end, part.shape.mesh.inverted, check);

        readOwners(scene, main, owner);
    }

    const hasGhosts = parts.some((part) => part.ghost);

    ghostEdges.fill(0);

    if (hasGhosts) {

        clearLayer(ghost);

        for (const { part, first, end } of scene.ranges) if (part.ghost) rasterize(scene, ghost, first, end, part.shape.mesh.inverted, check);

        readOwners(scene, ghost, ghostOwner);
        surfaceNormals(scene, ghost, normals);
        markEdges(ghost, ghostOwner, normals, ghostEdges);
    }

    surfaceNormals(scene, main, normals);

    // Cut material is flat, whatever the inner wall behind it looks like.
    if (cut)
        for (let i = 0; i < owner.length; i++) {

            if (owner[i] < CAP) continue;
            normals[i * 3] = normals[i * 3 + 1] = 0;
            normals[i * 3 + 2] = 1;
        }

    markEdges(main, owner, normals, edges);

    const w = width / SAMPLES,
        h = height / SAMPLES;

    const rgb = new Float32Array(w * h * 3);

    const spots = new Map<number, Spot>();

    let clash = 0;

    const palette = parts.map(({ color, index }) => ({
        color,
        cap: mix(color, [255, 255, 255], 0.35),
        hatch: mix(color, INK, 0.55),
        // A dark part needs light creases to show its shape.
        crease: luminance(color) > 0.35 ? mix(color, INK, 0.72) : mix(color, [255, 255, 255], 0.35),
        // Neighbours alternate direction and spacing, as on a drawing.
        slant: index % 2 ? 1 : -1,
        pitch: 13 + (index % 3) * 4,
    }));

    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {

            const i = y * width + x,
                code = owner[i];

            let r: number, g: number, b: number;

            if (code < 0) [r, g, b] = BACKGROUND;
            else if (code >= CAP) {

                const style = palette[code === CLASH ? 0 : code - CAP];

                const phase = (((x + style.slant * y) % style.pitch) + style.pitch) % style.pitch;

                const crossed = code === CLASH && (x + y) % 10 < 3;

                [r, g, b] = code === CLASH ? (crossed ? [120, 12, 12] : OVERLAP) : phase < 2 ? style.hatch : style.cap;

                if (code === CLASH) clash++;
            } else {

                const light = brightness(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]);

                const { color } = palette[code];

                // Strong light bleaches a little, which reads as a soft highlight.
                const shine = Math.max(0, light - 0.99) * 200;

                r = color[0] * light + shine;
                g = color[1] * light + shine;
                b = color[2] * light + shine;
            }

            if (edges[i]) {

                const line = edges[i] === CREASE && code >= 0 && code < CAP ? palette[code].crease : INK;

                const strength = edges[i] === OUTLINE ? 0.85 : 0.7;

                r += (line[0] - r) * strength;
                g += (line[1] - g) * strength;
                b += (line[2] - b) * strength;
            }

            if (hasGhosts) {

                const near = ghost.triangle[i] >= 0 && ghost.depth[i] > main.depth[i];

                const amount = ghostEdges[i] && (near || code < 0) ? 0.45 : near ? 0.14 : 0;

                r += (GHOST[0] - r) * amount;
                g += (GHOST[1] - g) * amount;
                b += (GHOST[2] - b) * amount;
            }

            const px = Math.floor(x / SAMPLES),
                py = Math.floor(y / SAMPLES),
                o = (py * w + px) * 3;

            rgb[o] += r;
            rgb[o + 1] += g;
            rgb[o + 2] += b;

            if (code >= 0 && code !== CLASH) {

                const index = code >= CAP ? code - CAP : code;

                const spot = spots.get(index) ?? { count: 0, x: 0, y: 0 };

                spot.count++;
                spot.x += px;
                spot.y += py;
                spots.set(index, spot);
            }
        }

    const share = 1 / (SAMPLES * SAMPLES);

    for (let i = 0; i < rgb.length; i++) rgb[i] = Math.min(255, rgb[i] * share);

    for (const spot of spots.values()) {

        spot.x /= spot.count;
        spot.y /= spot.count;
        spot.count *= share;
    }

    return { rgb, spots, clash: clash * share };
}

/** The finished sheet with drawing helpers in sheet pixels. */
class Sheet {
    readonly rgb: Uint8Array;

    readonly width: number;

    readonly height: number;

    constructor(width: number, height: number) {

        this.width = width;
        this.height = height;
        this.rgb = new Uint8Array(width * height * 3);
    }

    blend(x: number, y: number, color: Color, amount: number) {

        if (x < 0 || y < 0 || x >= this.width || y >= this.height || amount <= 0) return;

        const o = (Math.floor(y) * this.width + Math.floor(x)) * 3;

        for (let k = 0; k < 3; k++) this.rgb[o + k] += (color[k] - this.rgb[o + k]) * Math.min(1, amount);
    }

    line(x0: number, y0: number, x1: number, y1: number, color: Color, thickness = 1.5) {

        const half = thickness / 2,
            dx = x1 - x0,
            dy = y1 - y0;

        const squared = dx * dx + dy * dy || 1;

        for (let y = Math.floor(Math.min(y0, y1) - half - 1); y <= Math.max(y0, y1) + half + 1; y++)
            for (let x = Math.floor(Math.min(x0, x1) - half - 1); x <= Math.max(x0, x1) + half + 1; x++) {

                const s = Math.max(0, Math.min(1, ((x + 0.5 - x0) * dx + (y + 0.5 - y0) * dy) / squared));

                const distance = Math.hypot(x + 0.5 - x0 - s * dx, y + 0.5 - y0 - s * dy);

                this.blend(x, y, color, half + 0.5 - distance);
            }
    }

    text(text: string, x: number, y: number, color: Color, halo: Color = BACKGROUND) {

        const left = Math.round(x),
            top = Math.round(y);

        eachTextPixel(text, left, top, (px, py) => {

            for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) if (ox * ox + oy * oy <= 5) this.blend(px + ox, py + oy, halo, 0.55);
        });
        eachTextPixel(text, left, top, (px, py, coverage) => this.blend(px, py, color, coverage));
    }
}

interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// The largest 1, 2 or 5 × 10^n length that fits in a third of the cell.
function scaleBar(limitMm: number) {

    const step = 10 ** Math.floor(Math.log10(limitMm));

    return [5, 2, 1].map((n) => n * step).find((length) => length <= limitMm) ?? step;
}

const formatMm = (mm: number) => Number(mm.toPrecision(6)) + ' mm';

function shorten(id: string) {

    return id.length > 20 ? id.slice(0, 18) + '..' : id;
}

/** Name, axes and scale of one cell. Returns the areas that labels should stay out of. */
function annotate(sheet: Sheet, cell: Box, title: string, camera: Camera, scale: number): Box[] {

    sheet.text(title, cell.x + 12, cell.y + 10, INK);

    const origin = { x: cell.x + 34, y: cell.y + cell.height - 34 },
        reach = 20;

    // Draw the axis closest to the camera last.
    const order = axes.map((axis, i) => ({ axis, x: camera.right[i], y: camera.up[i], z: camera.toward[i] })).sort((a, b) => a.z - b.z);

    for (const { axis, x, y } of order) {

        const color = axisColors[axis];

        const length = Math.hypot(x, y);

        const tip = { x: origin.x + x * reach, y: origin.y - y * reach };

        sheet.line(origin.x, origin.y, tip.x, tip.y, color, length < 0.05 ? 7 : 2.5);

        // An axis along the line of sight gets its letter next to its dot.
        const letter = length < 0.05 ? { x: origin.x - 10, y: origin.y + 11 } : { x: tip.x + (x / length) * 9, y: tip.y - (y / length) * 9 };

        sheet.text(axis, letter.x - 5, letter.y - 7, color);
    }

    const mm = scaleBar((cell.width * 0.33) / scale),
        label = formatMm(mm);

    const width = mm * scale,
        right = cell.x + cell.width - 16,
        bottom = cell.y + cell.height - 14;

    sheet.line(right - width, bottom, right, bottom, INK, 2);
    sheet.line(right - width, bottom - 5, right - width, bottom + 3, INK, 2);
    sheet.line(right, bottom - 5, right, bottom + 3, INK, 2);
    sheet.text(label, right - width / 2 - textWidth(label) / 2, bottom - 22, INK);

    const barWidth = Math.max(width, textWidth(label));

    return [
        { x: cell.x, y: cell.y, width: textWidth(title) + 20, height: 30 },
        { x: cell.x, y: cell.y + cell.height - 68, width: 68, height: 68 },
        { x: right - width / 2 - barWidth / 2 - 6, y: bottom - 26, width: barWidth + 12, height: 34 },
    ];
}

// Largest parts first, each at the free place closest to its visible centre.
function placeLabels(sheet: Sheet, cell: Box, parts: RenderPart[], spots: Map<number, Spot>, taken: Box[]) {

    const visible = parts.filter((part) => !part.ghost && (spots.get(part.index)?.count ?? 0) >= 12).sort((a, b) => spots.get(b.index)!.count - spots.get(a.index)!.count);

    const placed: { box: Box; text: string; color: Color; spot: Spot }[] = [];

    for (const part of visible) {

        const spot = spots.get(part.index)!,
            text = shorten(part.id);

        const width = textWidth(text) + 8,
            height = TEXT_HEIGHT + 6;

        const centre = { x: cell.x + spot.x, y: cell.y + spot.y };

        let best: Box | undefined;

        for (let ring = 0; ring < 14 && !best; ring++)
            for (let k = 0; k < (ring ? 12 : 1) && !best; k++) {

                const angle = -Math.PI / 2 + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * (Math.PI / 6);

                const box = {
                    x: centre.x - width / 2 + Math.cos(angle) * ring * (width / 4 + 8),
                    y: centre.y - height / 2 + Math.sin(angle) * ring * 14,
                    width,
                    height,
                };

                const fits = box.x >= cell.x + 2 && box.y >= cell.y + 2 && box.x + width <= cell.x + cell.width - 2 && box.y + height <= cell.y + cell.height - 2;

                if (fits && !taken.some((other) => overlaps(box, other))) best = box;
            }

        // A crowded cell still names every part, at the price of an overlap.
        best ??= {
            x: Math.min(Math.max(centre.x - width / 2, cell.x + 2), cell.x + cell.width - width - 2),
            y: Math.min(Math.max(centre.y - height / 2, cell.y + 2), cell.y + cell.height - height - 2),
            width,
            height,
        };
        taken.push(best);
        placed.push({ box: best, text, color: part.color, spot: { ...spot, ...centre } });
    }

    for (const { box, spot } of placed) {

        const x = Math.min(Math.max(spot.x, box.x), box.x + box.width),
            y = Math.min(Math.max(spot.y, box.y), box.y + box.height);

        if (Math.hypot(x - spot.x, y - spot.y) < 6) continue;
        sheet.line(x, y, spot.x, spot.y, [255, 255, 255], 4);
        sheet.line(x, y, spot.x, spot.y, INK, 1.5);
        sheet.line(spot.x, spot.y, spot.x, spot.y, INK, 5);
    }

    for (const { box, text, color } of placed) sheet.text(text, box.x + 4, box.y + 3, mix(color, INK, 0.7), [255, 255, 255]);
}

function layout(count: number): Cell & { columns: number } {

    if (count === 1) return { columns: 1, width: 1024, height: 768 };

    if (count <= 4) return { columns: 2, width: 512, height: count === 2 ? 512 : 448 };

    return { columns: 3, width: 384, height: 384 };
}

function validate({ parts }: CompiledDesign | DesignPreview, { views, parts: focus, section, colors, poses }: RenderOptions) {

    const known = parts.map((part) => part.id);

    const unknown = focus?.filter((id) => !known.includes(id)) ?? [];

    if (unknown.length) throw new DesignFormatError('Unknown part ' + unknown.join(', ') + '. The design has ' + known.join(', ') + '.');

    if (views && (views.length > MAX_VIEWS || views.some((view) => !Object.hasOwn(cameras, view))))
        throw new DesignFormatError('Choose up to ' + MAX_VIEWS + ' views from ' + Object.keys(cameras).join(', ') + '.');

    if (section && (!axes.includes(section.axis) || !Number.isFinite(section.atMm))) throw new DesignFormatError('A section needs an axis x, y or z and a position in mm.');

    if (colors && colors !== 'material' && colors !== 'parts') throw new DesignFormatError('Color by material or parts.');

    if (poses && poses.length > MAX_POSES) throw new DesignFormatError('Render up to ' + MAX_POSES + ' poses at once.');
}

/** Draws the model as one PNG sheet with a cell per view or pose. Meshes are local and in metres. */
function toPNG(model: CompiledDesign | DesignPreview, options: RenderOptions = {}): RenderedSheet {

    validate(model, options);

    const { section, colors = 'material', poses, maxMs = MAX_MS } = options;

    const check = createCheck(maxMs, 'This picture takes too long to draw, because many large faces lie behind each other. Ask for one view, or simplify the parts.');

    const focus = new Set(options.parts?.length ? options.parts : model.parts.map((part) => part.id));

    const shapes = new Map<MeshData, Shape>();

    const parts = model.parts.map((part, index): RenderPart => {

        let shape = shapes.get(part.mesh);

        if (!shape) {

            const mesh = flatten(part.mesh);

            shape = { mesh, normals: cornerNormals(mesh) };
            shapes.set(part.mesh, shape);
        }

        return {
            index,
            id: part.id,
            color: colors === 'parts' ? partColor(index) : materialColor(part.material),
            ghost: !focus.has(part.id),
            shape,
            transform: part.transform,
        };
    });

    const cut: Cut | undefined = section && { axis: axes.indexOf(section.axis) as Cut['axis'], at: section.atMm };

    const views: RenderView[] = options.views?.length ? options.views : section ? [facing[section.axis], 'iso'] : ['front', 'iso'];

    const cells = poses?.length ? poses.map((pose, i) => ({ view: views[0], pose, name: 't' + (i + 1) })) : views.map((view) => ({ view, pose: undefined, name: view }));

    const { columns, ...cell } = layout(cells.length);

    const sheet = new Sheet(cell.width * columns, cell.height * Math.ceil(cells.length / columns));

    sheet.rgb.set(BACKGROUND);

    for (let filled = 3; filled < sheet.rgb.length; filled *= 2) sheet.rgb.copyWithin(filled, 0, Math.min(filled, sheet.rgb.length - filled));

    const buffers = createBuffers(cell);

    const emptyBounds = (): Bounds => ({ min: [Infinity, Infinity], max: [-Infinity, -Infinity] });

    // Poses share one camera, so motion shows as motion.
    let shared: Fit | undefined;

    if (poses?.length) {

        const bounds = emptyBounds();

        for (const pose of poses) growBounds(bounds, buildScene(parts, cameras[views[0]], pose, cut));

        if (bounds.min[0] <= bounds.max[0]) shared = fitBounds(bounds, cell);
    }

    const names = focus.size <= MAX_LABELS && colors === 'parts';

    cells.forEach(({ view, pose, name }, i) => {

        const camera = cameras[view];

        const scene = buildScene(parts, camera, pose, cut);

        const bounds = emptyBounds();

        growBounds(bounds, scene);

        if (bounds.min[0] > bounds.max[0] && !shared)
            throw new DesignFormatError('The section at ' + section?.axis + ' = ' + section?.atMm + ' mm leaves nothing to show. Choose a position inside the model.');

        const fit = shared ?? fitBounds(bounds, cell);

        const image = paintCell(scene, buffers, parts, camera, cut, toPixels(scene, cell, fit), fit, check);

        const box = { x: (i % columns) * cell.width, y: Math.floor(i / columns) * cell.height, width: cell.width, height: cell.height };

        for (let y = 0; y < cell.height; y++) sheet.rgb.set(image.rgb.subarray(y * cell.width * 3, (y + 1) * cell.width * 3), ((box.y + y) * sheet.width + box.x) * 3);

        const title = name + (section ? '  ' + section.axis + ' = ' + formatMm(section.atMm) : '') + (image.clash >= 4 ? '  red: overlap' : '');

        const taken = annotate(sheet, box, title, camera, fit.scale);

        if (!names) return;
        moveInside(image.spots, buffers.owner, buffers.main.width, buffers.main.height);
        placeLabels(sheet, box, parts, image.spots, taken);
    });

    for (let c = 1; c < columns; c++) sheet.line(c * cell.width, 0, c * cell.width, sheet.height, FRAME, 1);

    for (let y = cell.height; y < sheet.height; y += cell.height) sheet.line(0, y, sheet.width, y, FRAME, 1);

    return {
        png: encodePNG(sheet.rgb, sheet.width, sheet.height),
        width: sheet.width,
        height: sheet.height,
        legend: parts.filter((part) => !part.ghost).map(({ id, color }) => ({ partId: id, color: toHex(color) })),
    };
}

export const $$render = { toPNG } as const;
