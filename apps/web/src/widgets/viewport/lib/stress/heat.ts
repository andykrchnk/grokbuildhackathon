import {
    BufferAttribute,
    BufferGeometry,
    DataTexture,
    LinearFilter,
    LineBasicMaterial,
    LineSegments,
    Mesh,
    MeshBasicMaterial,
    RGBAFormat,
    ShaderMaterial,
    Vector2,
    Vector3,
    type Object3D,
} from 'three';

import { outlineSkin, rampPixels, type StressShape } from '@/entities/stress';

/** Only the main camera and the pointer see this layer; the contact shadow draws the plain parts. */
export const OVERLAY = 2;

/** Drawn over the parts that step back, in this order. */
export const order = { heat: 1, edges: 2, tint: 3, behind: 4, halo: 5, marks: 6 };

/** Overlays are for the eye only: a click goes to the part. */
export const ignorePointer = () => undefined;

/** Takes the place of a part's own surface, which would show through the coloured one. */
export const unseen = new MeshBasicMaterial({ visible: false });

/** A geometry over the points of another one, with its own triangles or lines. It bends along. */
export function shareGeometry(source: BufferGeometry, index: Uint32Array<ArrayBuffer>) {

    const geometry = new BufferGeometry();

    for (const name of ['position', 'normal']) geometry.setAttribute(name, source.getAttribute(name));

    if (source.morphAttributes.position) geometry.morphAttributes.position = source.morphAttributes.position;
    geometry.morphTargetsRelative = source.morphTargetsRelative;
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.boundingSphere = source.boundingSphere;

    return geometry;
}

/** Frees such a geometry, but not its points: their owner is still drawn. It can be drawn again afterwards. */
export function releaseGeometry(geometry: BufferGeometry) {

    const own = Object.entries(geometry.attributes);

    for (const [name] of own) geometry.deleteAttribute(name);

    geometry.dispose();

    for (const [name, attribute] of own) geometry.setAttribute(name, attribute);
}

const morph = {
    head: '#include <common>\n#include <morphtarget_pars_vertex>',
    body: '#include <begin_vertex>\n#include <morphtarget_vertex>\nvec4 seen = modelViewMatrix * vec4(transformed, 1.0);\ngl_Position = projectionMatrix * seen;',
};

const heatVertex = /* glsl */ `
    ${morph.head}
    attribute vec2 heat;
    uniform vec2 uView;
    varying vec2 vHeat;
    varying vec3 vFacing;
    varying vec3 vToEye;
    varying vec2 vAnchor;

    void main() {
        ${morph.body}
        vHeat = heat;
        vFacing = normalMatrix * normal;
        vToEye = -seen.xyz;

        // The hatching hangs on the middle of the part, so it stays put while the view moves.
        vec4 origin = projectionMatrix * modelViewMatrix[3];
        vAnchor = (origin.xy / max(origin.w, 0.001) * 0.5 + 0.5) * uView;
    }
`;

const heatFragment = /* glsl */ `
    uniform sampler2D uRamp;
    uniform float uPeak;
    uniform float uReach;
    uniform float uTimes;
    uniform float uTop;
    uniform float uMode;
    uniform float uLimit;
    uniform float uShown;
    uniform float uFade;
    uniform float uRatio;
    uniform vec3 uPlain;
    varying vec2 vHeat;
    varying vec3 vFacing;
    varying vec3 vToEye;
    varying vec2 vAnchor;

    void main() {
        float stress = min(vHeat.x, uPeak) * uTimes;
        float share = mix(stress / uTop, min(vHeat.y, uReach) * uTimes / uReach, uMode);
        vec3 color = texture2D(uRamp, vec2(clamp(share * uShown, 0.0, 1.0) * 0.99609375 + 0.001953125, 0.5)).rgb;

        // A line at every tenth of the scale, as wide as a hair at any zoom. It fades out where
        // lines would run into each other, and where the value hardly changes and a line would only
        // wander about.
        float level = share * 10.0;
        float dense = max(fwidth(level), 1e-6);
        float line = 1.0 - smoothstep(0.3 * uRatio, 0.3 * uRatio + 0.9, abs(fract(level + 0.5) - 0.5) / dense);
        line *= (1.0 - smoothstep(0.16, 0.34, dense * uRatio)) * smoothstep(0.001, 0.006, dense * uRatio);
        line *= step(0.5, level) * step(level, 10.4) * uShown;
        color *= 1.0 - 0.2 * line;

        // Where the material gives way: dark hatching on the colour, with a line around it.
        float past = (stress - uLimit) / max(fwidth(stress), 1e-6);
        float over = clamp(past + 0.5, 0.0, 1.0) * (1.0 - uMode) * smoothstep(0.6, 1.0, uShown);
        vec2 place = (gl_FragCoord.xy - vAnchor) / uRatio;
        float stripe = abs(fract((place.x + place.y) / 7.0) - 0.5) * 7.0 * 0.7071;
        float hatch = smoothstep(1.55 - 0.5 / uRatio, 1.55 + 0.5 / uRatio, stripe);
        float rim = 1.0 - smoothstep(0.7 * uRatio, 0.7 * uRatio + 1.0, abs(past));
        color = mix(color, vec3(0.13, 0.02, 0.03), over * max(hatch * 0.72, 0.0));
        color = mix(color, vec3(0.13, 0.02, 0.03), rim * (1.0 - uMode) * smoothstep(0.6, 1.0, uShown) * 0.8);

        color = mix(uPlain, color, smoothstep(0.0, 0.45, uShown));

        // An answer that no longer belongs to the setup keeps a third of its colour.
        float grey = dot(color, vec3(0.299, 0.587, 0.114));
        color = mix(color, mix(vec3(grey), uPlain, 0.55), uFade * 0.68);

        // Light only tells the form. It darkens a little and never bends a hue.
        vec3 facing = normalize(vFacing);
        vec3 eye = normalize(vToEye);
        float lit = 0.5 + 0.5 * dot(facing, normalize(vec3(-0.38, 0.8, 0.46)));
        color *= mix(0.74, 1.03, smoothstep(0.05, 0.95, lit)) * (1.0 - 0.14 * pow(1.0 - max(dot(facing, eye), 0.0), 3.0));

        gl_FragColor = vec4(min(color, 1.0), 1.0);
    }
`;

const bandVertex = /* glsl */ `
    ${morph.head}
    uniform vec3 uAxis;
    uniform vec2 uRange;
    varying float vAlong;

    void main() {
        ${morph.body}
        vAlong = (dot(position, uAxis) - uRange.x) / uRange.y;
    }
`;

const bandFragment = /* glsl */ `
    uniform vec3 uColor;
    uniform float uAlpha;
    uniform float uAt;
    uniform float uStill;
    varying float vAlong;

    void main() {
        // Sharp in front, with a long soft trail.
        float away = uAt - vAlong;
        float band = away < 0.0 ? exp(-away * away * 900.0) : exp(-away * away * 26.0);

        gl_FragColor = vec4(uColor, uAlpha * mix(0.07 + 0.5 * band, 0.26, uStill));
    }
`;

const tintVertex = /* glsl */ `
    ${morph.head}

    void main() {
        ${morph.body}
    }
`;

const tintFragment = /* glsl */ `
    uniform vec3 uColor;
    uniform float uAlpha;

    void main() {
        gl_FragColor = vec4(uColor, uAlpha);
    }
`;

function prepare<T extends Object3D>(object: T, renderOrder: number, layer = OVERLAY) {

    object.renderOrder = renderOrder;
    object.layers.set(layer);
    object.raycast = ignorePointer;

    return object;
}

function lineMaterial() {

    return new LineBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, opacity: 0 });
}

export type Heat = ReturnType<typeof createHeat>;

/** The coloured surface of an answer with its edges. Whoever draws it writes the uniforms and `bend[0]`. */
export function createHeat(shape: StressShape) {

    const geometry = new BufferGeometry();

    const heat = new Float32Array(shape.points * 2);

    for (let i = 0; i < shape.points; i++) {

        heat[i * 2] = shape.stress[i];
        heat[i * 2 + 1] = shape.deflection[i];
    }

    geometry.setAttribute('position', new BufferAttribute(shape.position, 3));
    geometry.setAttribute('heat', new BufferAttribute(heat, 2));
    geometry.setIndex(new BufferAttribute(shape.triangles, 1));
    // Every face has its own points, so this rounds a face and leaves its edges sharp.
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    // Room for the bending, which is drawn larger than it is.
    geometry.boundingSphere!.radius *= 1.7;
    geometry.morphAttributes.position = [new BufferAttribute(shape.move, 3)];
    geometry.morphTargetsRelative = true;

    const pixels = rampPixels();

    const ramp = new DataTexture(pixels, pixels.length / 4, 1, RGBAFormat);

    ramp.minFilter = ramp.magFilter = LinearFilter;
    ramp.needsUpdate = true;

    const uniforms = {
        uRamp: { value: ramp },
        uPeak: { value: 1 },
        uReach: { value: Math.max(shape.reachMm, 1e-30) },
        uTimes: { value: 1 },
        uTop: { value: 1 },
        uMode: { value: 0 },
        uLimit: { value: Infinity },
        uShown: { value: 0 },
        uFade: { value: 0 },
        uRatio: { value: 1 },
        uView: { value: new Vector2(1, 1) },
        uPlain: { value: new Vector3() },
    };

    // Drawn with the see-through parts but after them, so none of those lies over its colours.
    const material = new ShaderMaterial({
        vertexShader: heatVertex,
        fragmentShader: heatFragment,
        uniforms,
        transparent: true,
        depthWrite: true,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
    });

    /** Shared by everything that bends along. */
    const bend = [0];

    const surface = new Mesh(geometry, material);

    surface.morphTargetInfluences = bend;
    surface.renderOrder = order.heat;
    surface.castShadow = true;

    const lines = shareGeometry(geometry, outlineSkin(shape));

    const edges = prepare(new LineSegments(lines, lineMaterial()), order.edges);

    edges.material.color.set('#07090d');
    edges.morphTargetInfluences = bend;

    return {
        surface,
        edges,
        uniforms,
        bend,
        dispose: () => {

            releaseGeometry(lines);
            edges.material.dispose();
            geometry.dispose();
            material.dispose();
            ramp.dispose();
        },
    };
}

export type Band = ReturnType<typeof createBand>;

/** A band of light that runs along the longest side of a part while it is calculated. */
export function createBand(geometry: BufferGeometry, bend: number[]) {

    const low = new Vector3(Infinity, Infinity, Infinity),
        high = new Vector3(-Infinity, -Infinity, -Infinity),
        point = new Vector3();

    const position = geometry.getAttribute('position');

    for (let i = 0; i < position.count; i++) {

        point.fromBufferAttribute(position, i);
        low.min(point);
        high.max(point);
    }

    const size = high.clone().sub(low).toArray();

    const longest = size.indexOf(Math.max(...size));

    const uniforms = {
        uColor: { value: new Vector3() },
        uAlpha: { value: 0 },
        uAt: { value: 0 },
        uStill: { value: 0 },
        uAxis: { value: new Vector3().setComponent(longest, 1) },
        uRange: { value: new Vector2(low.getComponent(longest), size[longest] || 1) },
    };

    const material = new ShaderMaterial({ vertexShader: bandVertex, fragmentShader: bandFragment, uniforms, transparent: true, depthWrite: false, toneMapped: false });

    const mesh = prepare(new Mesh(geometry, material), order.tint);

    mesh.morphTargetInfluences = bend;
    mesh.visible = false;

    return { mesh, uniforms, dispose: () => material.dispose() };
}

export type Tint = ReturnType<typeof createTint>;

/** Lights up whole faces of a part. */
export function createTint(source: BufferGeometry, bend: number[]) {

    const uniforms = { uColor: { value: new Vector3() }, uAlpha: { value: 0 } };

    const material = new ShaderMaterial({ vertexShader: tintVertex, fragmentShader: tintFragment, uniforms, transparent: true, depthWrite: false, toneMapped: false });

    const area = prepare(new Mesh(new BufferGeometry(), material), order.tint);

    const border = prepare(new LineSegments(new BufferGeometry(), lineMaterial()), order.tint);

    // Seen through the part as well: a hold is often on the side that is turned away.
    border.material.depthTest = false;
    area.visible = border.visible = false;

    let shown = '';

    return {
        area,
        border,
        uniforms,
        /** Which triangles light up, and the lines around them, as numbers of points. */
        cover: (key: string, triangles: () => Uint32Array<ArrayBuffer>, lines: () => Uint32Array<ArrayBuffer>) => {

            if (key === shown) return;
            shown = key;
            releaseGeometry(area.geometry);
            releaseGeometry(border.geometry);
            area.geometry = shareGeometry(source, triangles());
            border.geometry = shareGeometry(source, lines());
            area.morphTargetInfluences = border.morphTargetInfluences = source.morphAttributes.position ? bend : undefined;
        },
        dispose: () => {

            releaseGeometry(area.geometry);
            releaseGeometry(border.geometry);
            material.dispose();
            border.material.dispose();
        },
    };
}
