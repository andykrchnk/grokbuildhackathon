import { BackSide, BufferAttribute, DynamicDrawUsage, GreaterDepth, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';

import { ignorePointer, order, OVERLAY } from './heat';

import type { Glyph } from './marks';

// Loads and holds as solid signs that keep their size on the screen. A few hundred of them are
// one draw per shape, and the graphics card moves them along when the part bends.

/** Six groups of four numbers per sign; see `write`. */
const GROUPS = ['iPlace', 'iMove', 'iWay', 'iOut', 'iForm', 'iLook'] as const;

const shared = /* glsl */ `
    attribute vec4 iPlace;
    attribute vec4 iMove;
    attribute vec4 iWay;
    attribute vec4 iOut;
    attribute vec4 iForm;
    attribute vec4 iLook;
    uniform float uHeight;
    uniform float uCap;
    uniform float uScale;
    uniform float uBend;
    uniform float uStretch;
    uniform float uInflate;
    varying vec3 vFacing;
    varying vec4 vLook;
    varying float vKind;

    vec3 seenWay(vec3 way) {
        return normalize(mat3(modelViewMatrix) * way);
    }

    vec4 anchor() {
        return modelViewMatrix * vec4(iPlace.xyz + iMove.xyz * uBend, 1.0);
    }

    // Length of a pixel at a distance. A part that is small on the screen gets smaller signs.
    float pixel(vec4 seen) {
        return min(max(-seen.z, 0.001) * 2.0 / (projectionMatrix[1][1] * uHeight), uCap);
    }
`;

const arrowVertex = /* glsl */ `
    ${shared}
    attribute float aEnd;

    void main() {
        vec4 seen = anchor();
        float px = pixel(seen) * (1.0 + 0.14 * min(iLook.w, 1.0));
        vec3 way = seenWay(iWay.xyz);
        vec3 toEye = normalize(-seen.xyz);
        vec3 side = cross(way, toEye);
        side = dot(side, side) > 0.0004 ? normalize(side) : vec3(1.0, 0.0, 0.0);
        vec3 up = cross(side, way);

        seen.xyz += side * iForm.z * px;
        if (dot(iOut.xyz, iOut.xyz) > 0.0) seen.xyz += seenWay(iOut.xyz) * iOut.w * px;

        float length = iWay.w * uStretch;
        float width = iForm.x;
        vec3 facing = side * normal.x + way * normal.y + up * normal.z;

        seen.xyz += (way * (iForm.y * length + aEnd * length + position.y * width) + (side * position.x + up * position.z) * width + facing * uInflate) * px;
        vFacing = facing;
        vLook = iLook;
        vKind = -1.0;
        gl_Position = projectionMatrix * seen;
    }
`;

// Three quarters of a turn, by the right hand: seen against its axis it runs counterclockwise.
const ringVertex = /* glsl */ `
    ${shared}
    attribute float aTurn;

    void main() {
        vec4 seen = anchor();
        float px = pixel(seen) * (1.0 + 0.14 * min(iLook.w, 1.0));
        vec3 start = normalize(cross(abs(iWay.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), iWay.xyz));
        vec3 way = seenWay(iWay.xyz);
        vec3 u = seenWay(start);
        vec3 v = cross(way, u);

        seen.xyz += way * (dot(way, -seen.xyz) < 0.0 ? -1.0 : 1.0) * iPlace.w * uScale;

        if (dot(iOut.xyz, iOut.xyz) > 0.0) seen.xyz += seenWay(iOut.xyz) * iOut.w * px;

        // Over a hole it stays small. Around a shaft it has to stay outside, however large that is on the screen.
        float radius = max(iPlace.w > 0.0 ? min(iMove.w * uScale, 54.0 * px) : iMove.w * uScale, iWay.w * px);
        float angle = aTurn * 4.7;
        vec3 away = u * cos(angle) + v * sin(angle);
        vec3 along = v * cos(angle) - u * sin(angle);
        vec3 facing = away * normal.x + along * normal.y + way * normal.z;

        seen.xyz += away * radius + (away * position.x + along * position.y + way * position.z + facing * uInflate) * px;
        vFacing = facing;
        vLook = iLook;
        vKind = -1.0;
        gl_Position = projectionMatrix * seen;
    }
`;

const padVertex = /* glsl */ `
    ${shared}
    varying vec2 vPad;
    varying float vTop;

    void main() {
        vec4 seen = anchor();
        float px = pixel(seen) * (1.0 + 0.14 * min(iLook.w, 1.0));
        vec3 way = seenWay(iWay.xyz);

        // Over the end of a hole that faces the viewer.
        if (iPlace.w > 0.0) {
            way *= dot(way, -seen.xyz) < 0.0 ? -1.0 : 1.0;
            seen.xyz += way * iPlace.w * uScale;
        }

        vec3 side = normalize(cross(abs(way.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), way));
        vec3 up = cross(way, side);

        // A bolted plate has corners; what slides or rests is round.
        vec2 rim = position.xy;
        float corner = pow(pow(abs(rim.x), 5.0) + pow(abs(rim.y), 5.0) + 1e-9, -0.2) * length(rim);
        rim *= iForm.w < 0.5 ? corner * 0.92 : 1.0;

        float radius = max(min(iMove.w * uScale * 1.12, 30.0 * px), 11.0 * px);
        vec3 facing = side * normal.x + up * normal.y + way * normal.z;

        seen.xyz += (side * rim.x + up * rim.y) * radius + (way * (position.z * 4.0 + 0.6) + facing * uInflate) * px;
        vPad = rim;
        vTop = normal.z;
        vFacing = facing;
        vLook = iLook;
        vKind = iForm.w;
        gl_Position = projectionMatrix * seen;
    }
`;

const fragment = /* glsl */ `
    uniform vec3 uLoad;
    uniform vec3 uHold;
    uniform vec3 uHalo;
    uniform vec3 uAccent;
    uniform float uPass;
    varying vec3 vFacing;
    varying vec4 vLook;
    varying float vKind;
    #ifdef PAD
        varying vec2 vPad;
        varying float vTop;
    #endif

    float stroke(float distance) {
        float soft = fwidth(distance);

        return 1.0 - smoothstep(-soft, soft, distance);
    }

    void main() {
        float picked = step(1.5, vLook.w);

        // First what shows through the part, then the outline, then the sign itself.
        if (uPass > 0.5 && uPass < 1.5) {
            gl_FragColor = vec4(mix(uHalo, uAccent, picked), vLook.y * mix(0.85, 1.0, picked));
            return;
        }

        vec3 color = mix(uLoad, uHold, vLook.x);
        float lit = 0.5 + 0.5 * dot(normalize(vFacing), normalize(vec3(-0.38, 0.8, 0.46)));

        color *= mix(0.72, 1.06, lit);
        color = mix(color, vec3(1.0), 0.12 * min(vLook.w, 1.0));

        #ifdef PAD
            if (abs(vTop) > 0.9) {
                // The same signs as in the tags: a lock, an arrow to both sides, an arrow onto a line.
                vec2 at = vec2(abs(vPad.x), vPad.y);
                float ink;

                if (vKind < 0.5) {
                    float body = length(max(abs(vPad - vec2(0.0, -0.2)) - vec2(0.31, 0.21), 0.0)) - 0.08;
                    float bow = at.y > 0.2 ? abs(length(at - vec2(0.0, 0.2)) - 0.23) - 0.065 : max(abs(at.x - 0.23) - 0.065, -at.y);
                    ink = min(body, bow);
                } else if (vKind < 1.5) {
                    ink = min(max(abs(at.y) - 0.085, at.x - 0.5), max(at.x + abs(at.y) - 0.68, 0.34 - at.x));
                } else {
                    float arrow = min(max(at.x - 0.075, max(at.y - 0.52, -at.y)), max((at.x - at.y - 0.3) * 0.7, at.y - 0.04));
                    ink = min(arrow, max(at.x - 0.42, abs(at.y + 0.46) - 0.075));
                }

                ink = stroke(ink);
                color = mix(color, uHalo, ink);
            }
        #endif

        gl_FragColor = vec4(min(color, 1.0), vLook.y * (uPass < 0.5 ? vLook.z : 1.0));
    }
`;

interface Outline {
    position: number[];
    normal: number[];
    /** Share of the way along the sign, for the shapes that stretch. */
    along: number[];
    index: number[];
}

const outline = (): Outline => ({ position: [], normal: [], along: [], index: [] });

/** Joins two rings of points that follow each other in the lists. */
function join(index: number[], a: number, b: number, sides: number) {

    for (let k = 0; k < sides; k++) index.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
}

const SIDES = 18;

/** Head of an arrow and half the width of its shaft, in pixels. */
const head = { length: 12.5, radius: 5, neck: 1.6 };

/** Turns pairs of points (radius, height, share) around the y axis. Every pair has its own points, so the corners stay sharp. */
function turn(out: Outline, pairs: readonly (readonly [readonly [number, number, number], readonly [number, number, number]])[]) {

    for (const [a, b] of pairs) {

        const first = out.position.length / 3;

        // The shaft runs from one end to the other, so its height says nothing about its slope.
        const slope = a[2] === b[2] ? [b[1] - a[1], a[0] - b[0]] : [1, 0];

        const size = Math.hypot(...slope) || 1;

        for (const [radius, height, share] of [a, b])
            for (let k = 0; k <= SIDES; k++) {

                const angle = (k / SIDES) * 2 * Math.PI;

                out.position.push(radius * Math.cos(angle), height, radius * Math.sin(angle));
                out.normal.push((Math.cos(angle) * slope[0]) / size, slope[1] / size, (Math.sin(angle) * slope[0]) / size);
                out.along.push(share);
            }

        join(out.index, first + SIDES + 1, first, SIDES);
    }

    return out;
}

function arrowOutline() {

    const { length, radius, neck } = head;

    return turn(outline(), [
        [
            [0, 0, 0],
            [neck, 0, 0],
        ],
        [
            [neck, 0, 0],
            [neck, 1 - length, 1],
        ],
        [
            [neck, 1 - length, 1],
            [radius, -length, 1],
        ],
        [
            [radius, -length, 1],
            [0, 0, 1],
        ],
    ]);
}

function ringOutline() {

    const out = outline();

    const steps = 40,
        around = 10;

    for (let i = 0; i <= steps; i++)
        for (let k = 0; k <= around; k++) {

            const angle = (k / around) * 2 * Math.PI;

            out.position.push(head.neck * Math.cos(angle), 0, head.neck * Math.sin(angle));
            out.normal.push(Math.cos(angle), 0, Math.sin(angle));
            out.along.push(i / steps);
        }

    for (let i = 0; i < steps; i++) join(out.index, (i + 1) * (around + 1), i * (around + 1), around);

    // The head sits on the end and points along the turn.
    const { length, radius } = head;

    return turn(out, [
        [
            [0, -1, 1],
            [radius, -1, 1],
        ],
        [
            [radius, -1, 1],
            [0, length - 1, 1],
        ],
    ]);
}

function padOutline() {

    const out = outline();

    const sides = 48;

    const wall = (a: [number, number], b: [number, number], normal: [number, number]) => {

        const first = out.position.length / 3;

        const size = Math.hypot(...normal);

        for (const [radius, height] of [a, b])
            for (let k = 0; k <= sides; k++) {

                const angle = (k / sides) * 2 * Math.PI;

                out.position.push(radius * Math.cos(angle), radius * Math.sin(angle), height);
                out.normal.push((Math.cos(angle) * normal[0]) / size, (Math.sin(angle) * normal[0]) / size, normal[1] / size);
                out.along.push(0);
            }

        join(out.index, first, first + sides + 1, sides);
    };

    // Closed below as well: through a part it is often seen from behind.
    wall([0, 0], [1, 0], [0, -1]);
    wall([1, 0], [1, 0.72], [1, 0]);
    wall([1, 0.72], [0.9, 1], [1, 0.8]);
    wall([0.9, 1], [0, 1], [0, 1]);

    return out;
}

const shapes = {
    arrow: { outline: arrowOutline, vertex: arrowVertex, along: 'aEnd' },
    ring: { outline: ringOutline, vertex: ringVertex, along: 'aTurn' },
    pad: { outline: padOutline, vertex: padVertex, along: 'aFlat' },
};

function createShape(shape: Glyph['shape'], uniforms: Record<string, { value: unknown }>) {

    const { outline: draw, vertex, along } = shapes[shape];

    const { position, normal, along: shares, index } = draw();

    const geometry = new InstancedBufferGeometry();

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
    geometry.setAttribute(along, new BufferAttribute(new Float32Array(shares), 1));
    geometry.setIndex(index);
    geometry.instanceCount = 0;

    const layer = (pass: number, renderOrder: number, options: object) => {

        const material = new ShaderMaterial({
            vertexShader: vertex,
            fragmentShader: fragment,
            defines: shape === 'pad' ? { PAD: '' } : {},
            uniforms: { ...uniforms, uPass: { value: pass }, uInflate: { value: pass === 1 ? 1.4 : 0 } },
            transparent: true,
            toneMapped: false,
            ...options,
        });

        const mesh = new Mesh(geometry, material);

        mesh.renderOrder = renderOrder;
        mesh.layers.set(OVERLAY);
        mesh.raycast = ignorePointer;
        mesh.frustumCulled = false;

        return mesh;
    };

    const meshes = [
        layer(0, order.behind, { depthWrite: false, depthFunc: GreaterDepth }),
        layer(1, order.halo, { depthWrite: false, side: BackSide }),
        layer(2, order.marks, { depthWrite: true }),
    ];

    let room = 0;

    return {
        meshes,
        write: (glyphs: readonly Glyph[], emphasis: (glyph: Glyph) => number) => {

            if (glyphs.length > room) {

                room = Math.max(16, glyphs.length * 2);
                // The graphics card keeps the old size of a list until it is freed.
                geometry.dispose();

                for (const name of GROUPS) geometry.setAttribute(name, new InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(DynamicDrawUsage));
            }

            glyphs.forEach((glyph, i) => {

                const { at, move, way, out, reach, radius, length, lift, width, from, aside, kind, tone, alpha, clear } = glyph;

                const rows = [
                    [at.x, at.y, at.z, reach],
                    [move.x, move.y, move.z, radius],
                    [way.x, way.y, way.z, length],
                    [out.x, out.y, out.z, lift],
                    [width, from, aside, kind],
                    [tone === 'hold' ? 1 : 0, alpha, clear, emphasis(glyph)],
                ];

                rows.forEach((row, k) => (geometry.getAttribute(GROUPS[k]) as InstancedBufferAttribute).set(row, i * 4));
            });

            if (glyphs.length) for (const name of GROUPS) (geometry.getAttribute(name) as InstancedBufferAttribute).needsUpdate = true;
            geometry.instanceCount = glyphs.length;

            for (const mesh of meshes) mesh.visible = glyphs.length > 0;
        },
        dispose: () => {

            geometry.dispose();

            for (const { material } of meshes) material.dispose();
        },
    };
}

export type Glyphs = ReturnType<typeof createGlyphs>;

/** Draws signs. `write` puts them on the graphics card; the uniforms move them from frame to frame. */
export function createGlyphs() {

    const uniforms = {
        uHeight: { value: 1 },
        uCap: { value: Infinity },
        uScale: { value: 1 },
        uBend: { value: 0 },
        uStretch: { value: 1 },
        uLoad: { value: new Vector3() },
        uHold: { value: new Vector3() },
        uHalo: { value: new Vector3() },
        uAccent: { value: new Vector3() },
    };

    const kinds = (Object.keys(shapes) as Glyph['shape'][]).map((shape) => ({ shape, ...createShape(shape, uniforms) }));

    return {
        meshes: kinds.flatMap(({ meshes }) => meshes),
        uniforms,
        write: (glyphs: readonly Glyph[], emphasis: (glyph: Glyph) => number) => {

            for (const { shape, write } of kinds)
                write(
                    glyphs.filter((glyph) => glyph.shape === shape),
                    emphasis,
                );
        },
        dispose: () => {

            for (const { dispose } of kinds) dispose();
        },
    };
}
