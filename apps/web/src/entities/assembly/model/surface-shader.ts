import type { Pattern } from './look.ts';

// Surfaces are drawn from the part's own millimetres instead of UVs, which CAD meshes lack.
// Every pattern is written at its real size. From further away, where it would fall below a
// few pixels, the whole pattern doubles in steps, so a print layer or a weave stays readable
// on a large frame and turns true to scale when the camera comes close.

export const vertexPars = /* glsl */ `
attribute vec4 surface;
uniform float uPixels;
varying vec3 vPoint;
varying vec3 vOwn;
flat varying vec3 vFrame;
flat varying float vTexel;
flat varying float vSize;

vec3 toOwn(vec3 v, float along) { return along < 0.5 ? v : along < 1.5 ? v.yzx : v.zxy; }
vec3 toPart(vec3 v, float along) { return along < 0.5 ? v : along < 1.5 ? v.zxy : v.yzx; }
`;

export const vertexMain = /* glsl */ `
float frame = floor(surface.w);
vFrame = vec3(mod(frame, 3.0), mod(floor(frame / 3.0), 3.0), step(8.5, frame));
vSize = exp2((surface.w - frame) * 32.0 - 8.0);
vPoint = surface.xyz;
vOwn = toOwn(objectNormal, vFrame.x);
{
    // Millimetres one screen pixel covers at the middle of the part, the same for all of it.
    vec3 middle = position - toPart(surface.xyz, vFrame.x) / 1000.0;
    float away = length((modelViewMatrix * vec4(middle, 1.0)).xyz);
    vTexel = 2000.0 * away / (projectionMatrix[1][1] * uPixels * length(modelMatrix[0].xyz));
}
`;

const helpers = /* glsl */ `
uniform sampler2D uNoise;
uniform sampler2D uRelief;
uniform float uDepth;
uniform mat3 normalMatrix;
varying vec3 vPoint;
varying vec3 vOwn;
flat varying vec3 vFrame;
flat varying float vTexel;
flat varying float vSize;

struct Skin {
    vec3 tint;
    vec3 slope;
    float rough;
    // Direction across brushing or cutting marks.
    vec3 across;
};

vec3 toPart(vec3 v, float along) { return along < 0.5 ? v : along < 1.5 ? v.zxy : v.yzx; }

vec3 sides(vec3 n) {
    vec3 w = n * n;
    w *= w;
    return w / (w.x + w.y + w.z);
}

vec4 noiseAt(vec3 p, vec3 w, float tile) {
    return texture2D(uNoise, p.yz / tile) * w.x + texture2D(uNoise, p.zx / tile) * w.y + texture2D(uNoise, p.xy / tile) * w.z;
}

// 128 of 255 is a level surface.
#define LEVEL 0.50196

vec3 sandAt(vec3 p, vec3 w, float tile) {
    vec2 x = texture2D(uRelief, p.yz / tile).xy - LEVEL;
    vec2 y = texture2D(uRelief, p.zx / tile).xy - LEVEL;
    vec2 z = texture2D(uRelief, p.xy / tile).xy - LEVEL;
    return vec3(0.0, x) * w.x + vec3(y.y, 0.0, y.x) * w.y + vec3(z, 0.0) * w.z;
}

vec3 pebblesAt(vec3 p, vec3 w, float tile) {
    vec2 x = texture2D(uRelief, p.yz / tile).zw - LEVEL;
    vec2 y = texture2D(uRelief, p.zx / tile).zw - LEVEL;
    vec2 z = texture2D(uRelief, p.xy / tile).zw - LEVEL;
    return vec3(0.0, x) * w.x + vec3(y.y, 0.0, y.x) * w.y + vec3(z, 0.0) * w.z;
}

// How much of a periodic pattern survives at this size on screen.
float visible(float phase) { return 1.0 - smoothstep(0.3, 0.75, fwidth(phase)); }

// Millimetres one pixel covers here, without the jump where angles wrap around.
float footprint(vec3 p) { return max(fwidth(p.x), max(fwidth(p.y), fwidth(p.z))); }

float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

vec3 upAxis() { return vFrame.y < 0.5 ? vec3(1.0, 0.0, 0.0) : vFrame.y < 1.5 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0); }

// Lines around a turned part, along any other: position across the marks, position along
// them, and the direction across them. Sides follow the outline of the part, so marks run
// through a rounded corner without a break.
void marks(vec3 p, vec3 n, out float across, out float along, out vec3 direction) {
    if (vFrame.z > 0.5) {
        float radius = max(length(p.yz), 1e-4);
        along = p.y / radius * 18.0;
        bool face = abs(n.x) > 0.7;
        across = face ? radius : p.x;
        direction = face ? vec3(0.0, p.yz / radius) : vec3(1.0, 0.0, 0.0);
        return;
    }
    vec3 up = upAxis();
    if (abs(dot(n, up)) > 0.7) {
        direction = vFrame.y > 1.5 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
        across = dot(p, direction);
        along = vFrame.y < 0.5 ? p.y : p.x;
        return;
    }
    vec3 around = normalize(cross(up, n));
    // A tall part is finished along its height, a flat one around its rim.
    direction = vFrame.y < 0.5 ? around : up;
    across = dot(p, direction);
    along = dot(p, vFrame.y < 0.5 ? up : around);
}

// Flat coordinates for a weave or a knurl. They close around a turned part without a seam.
void wrap(vec3 p, vec3 n, float pitch, float repeat, out vec2 uv, out vec3 du, out vec3 dv) {
    if (vFrame.z > 0.5 && abs(n.x) < 0.7) {
        float radius = max(length(p.yz), 1e-4);
        float turns = repeat * max(1.0, round(6.28318 * radius / (repeat * pitch)));
        uv = vec2((atan(p.z, p.y) / 6.28318 + 0.5) * turns, p.x / pitch);
        du = vec3(0.0, -p.z, p.y) / radius;
        dv = vec3(1.0, 0.0, 0.0);
    } else if (abs(n.x) > max(abs(n.y), abs(n.z))) {
        uv = p.yz / pitch;
        du = vec3(0.0, 1.0, 0.0);
        dv = vec3(0.0, 0.0, 1.0);
    } else if (abs(n.y) > abs(n.z)) {
        uv = p.xz / pitch;
        du = vec3(1.0, 0.0, 0.0);
        dv = vec3(0.0, 0.0, 1.0);
    } else {
        uv = p.xy / pitch;
        du = vec3(1.0, 0.0, 0.0);
        dv = vec3(0.0, 1.0, 0.0);
    }
}
`;

interface PatternCode {
    /** How many pixels a millimetre of the pattern needs to stay readable. */
    pixelsPerMm: number;
    /** Parts smaller than this many millimetres get the pattern shrunk to them, or they would show a fragment of it. */
    fits?: number;
    code: string;
}

const patterns: Record<Exclude<Pattern, 'plain'>, PatternCode> = {
    // Bead blasting, fine sanding, moulded matte plastic.
    grit: {
        pixelsPerMm: 11,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec3 slope = sandAt(p, sides(n), 9.0);
    return Skin(vec3(1.0), slope * 0.2, 0.0, vec3(0.0));
}`,
    },
    brushed: {
        pixelsPerMm: 7,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    float across, along;
    vec3 direction;
    marks(p, n, across, along, direction);
    float hair = texture2D(uNoise, vec2(along / 170.0, across / 13.0)).g;
    float band = texture2D(uNoise, vec2(along / 420.0, across / 46.0)).r;
    float bend = texture2D(uRelief, vec2(along / 210.0, across / 11.0)).y - LEVEL;
    float streak = ((hair - 0.5) * 0.6 + (band - 0.5) * 0.4) * uDepth;
    return Skin(vec3(1.0 + streak * 0.24), direction * bend * 0.3, streak * 0.2, direction);
}`,
    },
    // Lathe grooves on turned parts, the arcs of a face mill on plates.
    machined: {
        pixelsPerMm: 9,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    float across, along;
    vec3 direction;
    marks(p, n, across, along, direction);
    float feed = 0.34;
    bool plate = vFrame.z < 0.5 && (vFrame.y < 1.5 ? abs(n.y) : abs(n.z)) > 0.9;
    if (plate) {
        float side = vFrame.y < 1.5 ? p.z : p.y;
        float lane = floor(side / 26.0 + 0.5);
        float v = side - lane * 26.0;
        float reach = sqrt(max(17.0 * 17.0 - v * v, 1.0));
        across = p.x + reach + lane * 7.3;
        vec2 slant = normalize(vec2(1.0, -v / reach));
        direction = vFrame.y < 1.5 ? vec3(slant.x, 0.0, slant.y) : vec3(slant.x, slant.y, 0.0);
        along = side;
    } else if (vFrame.z < 0.5 && abs(dot(n, upAxis())) < 0.7) {
        // The side of a mill leaves its marks upright.
        direction = normalize(cross(upAxis(), n));
        across = dot(p, direction);
    }
    float phase = across / feed;
    float seen = visible(phase);
    float groove = hash(floor(phase)) - 0.5;
    float chatter = texture2D(uNoise, vec2(along / 90.0, across / 60.0)).r - 0.5;
    float wave = sin(phase * 6.28318);
    return Skin(vec3(1.0 + (groove * 0.1 + chatter * 0.1) * seen), direction * wave * 0.1 * (0.7 + chatter) * seen, chatter * 0.1, direction);
}`,
    },
    cast: {
        pixelsPerMm: 3,
        fits: 20,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec3 w = sides(n);
    vec4 cloud = noiseAt(p, w, 70.0);
    vec3 slope = sandAt(p, w, 32.0);
    return Skin(vec3(1.0 + (cloud.r - 0.5) * 0.22 + (cloud.g - 0.5) * 0.2), slope * 0.85, (cloud.r - 0.5) * 0.15, vec3(0.0));
}`,
    },
    // Leather grain and moulded grips.
    pebble: {
        pixelsPerMm: 6,
        fits: 14,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec3 w = sides(n);
    float height = noiseAt(p, w, 17.0).a;
    vec3 slope = pebblesAt(p, w, 17.0);
    return Skin(vec3(0.86 + 0.18 * smoothstep(0.0, 0.5, height)), slope * -0.55, (0.5 - height) * 0.12, vec3(0.0));
}`,
    },
    knurled: {
        pixelsPerMm: 5.5,
        fits: 10,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    // A turned part is knurled where a hand grips it, not on its end faces.
    if (vFrame.z > 0.5 && abs(n.x) > 0.7) {
        float ring = length(p.yz) / 0.4;
        return Skin(vec3(1.0), vec3(0.0, normalize(p.yz + 1e-4)) * sin(ring * 6.28318) * 0.07 * visible(ring), 0.0, vec3(0.0));
    }
    vec2 uv;
    vec3 du, dv;
    wrap(p, n, 1.3, 1.0, uv, du, dv);
    vec2 cut = vec2(uv.x + uv.y * 0.6, uv.x - uv.y * 0.6);
    vec2 t = abs(fract(cut) - 0.5) * 2.0;
    float seen = 1.0 - smoothstep(0.3, 0.75, footprint(p) / 1.3);
    float groove = max(t.x, t.y);
    vec2 way = t.x > t.y ? vec2(1.0, 0.6) * sign(fract(cut.x) - 0.5) : vec2(1.0, -0.6) * sign(fract(cut.y) - 0.5);
    vec3 slope = (du * way.x + dv * way.y) * -0.62 * smoothstep(0.12, 0.3, groove);
    return Skin(vec3(1.0 - 0.45 * smoothstep(0.72, 1.0, groove) * seen), slope * seen, 0.0, vec3(0.0));
}`,
    },
    // Filament printing: stacked beads on the sides, raster lines on level faces.
    layers: {
        pixelsPerMm: 19,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec3 up = upAxis();
    float level = smoothstep(0.97, 0.985, abs(dot(n, up)));
    vec3 flow = vFrame.y < 0.5 ? vec3(0.0, 0.7071, 0.7071) : vFrame.y < 1.5 ? vec3(0.7071, 0.0, 0.7071) : vec3(0.7071, 0.7071, 0.0);
    float stack = dot(p, up) / 0.2 + 0.25;
    float raster = dot(p, flow) / 0.42;
    float phase = level > 0.5 ? raster : stack;
    float seen = 1.0 - smoothstep(0.3, 0.75, level > 0.5 ? fwidth(raster) : fwidth(stack));
    float bead = fract(phase) * 2.0 - 1.0;
    float seam = bead * bead;
    seam *= seam;
    vec3 slope = (level > 0.5 ? flow * 0.5 : up) * bead * 0.42;
    float tone = (hash(floor(phase)) - 0.5) * 0.05 - (level > 0.5 ? 0.1 : 0.2) * seam;
    return Skin(vec3(1.0 + tone * seen), slope * seen, seam * 0.12 * seen, vec3(0.0));
}`,
    },
    // Growth rings around a pith beside the part, cut by whatever face is looked at.
    grain: {
        pixelsPerMm: 1.6,
        fits: 60,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    float skew = p.y * 0.83 + p.z * 0.56;
    vec4 drift = texture2D(uNoise, vec2(p.x / 620.0, skew / 210.0));
    float sway = texture2D(uNoise, vec2(p.x / 540.0 + 0.4, skew / 180.0 + 0.7)).r;
    vec2 pith = vec2(p.y + 31.0, p.z - 17.0) + (vec2(drift.r, sway) - 0.5) * 24.0;
    float ring = length(pith) / 5.2 + (texture2D(uNoise, vec2(p.x / 300.0, skew / 90.0)).r - 0.5) * 0.8;
    float t = fract(ring);
    float seen = visible(ring);
    float late = smoothstep(0.25, 0.92, t) * (1.0 - smoothstep(0.95, 1.0, t));
    late = mix(0.36, late, seen) * (0.65 + 0.7 * hash(floor(ring)));
    float end = smoothstep(0.55, 0.9, abs(n.x));
    float fibre = texture2D(uNoise, vec2(p.x / 190.0, skew / 11.0)).g;
    float pore = smoothstep(0.62, 0.86, texture2D(uNoise, vec2(p.x / 95.0 + 0.3, skew / 17.0)).g) * (1.0 - end);
    fibre = mix(fibre, texture2D(uNoise, p.yz / 24.0).g, end);
    vec3 tint = mix(vec3(1.12, 1.1, 1.07), vec3(0.72, 0.62, 0.51), late * 0.85);
    tint *= 1.0 + (fibre - 0.5) * 0.2;
    tint *= mix(vec3(1.0), vec3(0.66, 0.56, 0.48), pore * 0.75);
    tint *= mix(1.0, 0.82, end);
    float groove = texture2D(uRelief, vec2(p.x / 190.0, skew / 11.0)).y - LEVEL;
    return Skin(tint, vec3(0.0, 0.83, 0.56) * groove * 0.2 * (1.0 - end), 0.1 * pore - 0.08 * late, vec3(0.0));
}`,
    },
    // Two over two twill. The tows tilt, so the highlight walks along the diagonals.
    weave: {
        pixelsPerMm: 2.8,
        fits: 34,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec2 uv;
    vec3 du, dv;
    wrap(p, n, 2.0, 4.0, uv, du, dv);
    vec2 cell = floor(uv);
    vec2 f = fract(uv) - 0.5;
    float seen = 1.0 - smoothstep(0.3, 0.75, footprint(p) / 2.0);
    bool warp = mod(cell.x + cell.y, 4.0) < 1.5;
    float across = warp ? f.x : f.y;
    // Position along the float of the tow over two cells, from -1 to 1.
    float along = warp ? (mod(cell.y + cell.x, 4.0) + f.y + 0.5) - 1.0 : (mod(cell.x + cell.y, 4.0) + f.x + 0.5) - 3.0;
    vec3 wide = warp ? du : dv;
    vec3 run = warp ? dv : du;
    float strand = texture2D(uNoise, warp ? vec2(uv.y / 60.0, uv.x / 2.6) : vec2(uv.x / 60.0, uv.y / 2.6)).g;
    float gap = smoothstep(0.36, 0.5, abs(across));
    vec3 slope = wide * across * 0.7 + run * along * 0.34;
    float tone = (warp ? 1.5 : 0.62) * (0.8 + 0.4 * strand) * (1.0 - 0.6 * gap);
    // Tows of a pale fibre differ far less than those of carbon.
    float pale = smoothstep(0.03, 0.3, dot(diffuse, vec3(0.2126, 0.7152, 0.0722)));
    tone = mix(tone, 1.0 + (tone - 1.0) * 0.3, pale);
    return Skin(vec3(mix(1.0, tone, seen)), slope * seen, 0.0, vec3(0.0));
}`,
    },
    // Concrete and stone: clouds, aggregate and pores.
    mineral: {
        pixelsPerMm: 1.8,
        fits: 40,
        code: /* glsl */ `
Skin pattern(vec3 p, vec3 n) {
    vec3 w = sides(n);
    vec4 wide = noiseAt(p, w, 210.0);
    vec4 close = noiseAt(p + 7.0, w, 58.0);
    float pore = smoothstep(0.1, 0.5, close.b) * uDepth;
    float tone = 1.0 + (wide.r - 0.5) * 0.34 + (close.g - 0.5) * 0.26;
    // Polished stone shows its crystals instead of pores.
    float crystal = noiseAt(p + 3.0, w, 34.0).g;
    float fleck = (smoothstep(0.66, 0.74, crystal) * 0.5 - smoothstep(0.34, 0.26, crystal) * 0.5) * (1.0 - min(uDepth, 1.0));
    return Skin(vec3((tone + fleck) * (1.0 - 0.5 * pore)), sandAt(p, w, 26.0) * 0.4, pore * 0.1 - abs(fleck) * 0.1, vec3(0.0));
}`,
    },
};

const main = /* glsl */ `
vec3 own = normalize(vOwn);
Skin skin;
{
    float level = max(min(0.0, log2(vSize / FITS)), log2(vTexel * PIXELS_PER_MM));
    float step_ = floor(level);
    float between = smoothstep(0.35, 0.65, level - step_);
    vec3 p = vPoint / exp2(step_);
    skin = pattern(p, own);
    // The next size fades in while zooming, only over the middle of each step.
    if (between > 0.0) {
        Skin next = pattern(p * 0.5, own);
        skin.tint = mix(skin.tint, next.tint, between);
        skin.slope = mix(skin.slope, next.slope, between);
        skin.rough = mix(skin.rough, next.rough, between);
    }
}
diffuseColor.rgb *= skin.tint;
`;

const roughnessMain = /* glsl */ `
roughnessFactor = clamp(roughnessFactor + skin.rough, 0.04, 1.0);
`;

const normalMain = /* glsl */ `
{
    vec3 slope = skin.slope * uDepth;
    vec3 bent = normalize(own - (slope - dot(slope, own) * own));
    normal = normalize(normalMatrix * toPart(bent, vFrame.x));
    #ifdef DOUBLE_SIDED
        normal *= faceDirection;
    #endif
}
`;

const anisotropyMain = /* glsl */ `
#ifdef USE_ANISOTROPY
{
    vec3 across = normalMatrix * toPart(skin.across, vFrame.x);
    across -= dot(across, normal) * normal;
    float size = length(across);
    material.anisotropy *= step(1e-5, size);
    material.alphaT = mix(pow2(material.roughness), 1.0, pow2(material.anisotropy));
    material.anisotropyT = size > 1e-5 ? across / size : normalize(cross(normal, vec3(0.31, 0.95, 0.02)));
    material.anisotropyB = cross(normal, material.anisotropyT);
}
#endif
`;

// Glass is thin where you look straight through it and dense at its rim and in its highlights.
const clearMain = /* glsl */ `
{
    float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.5);
    vec3 shine = totalSpecular;
    diffuseColor.a = saturate(mix(diffuseColor.a, 0.6, rim) + max(shine.r, max(shine.g, shine.b)) * 0.8);
}
`;

interface Source {
    vertexShader: string;
    fragmentShader: string;
}

function insert(source: string, chunk: string, code: string) {

    const include = `#include <${chunk}>`;

    return source.replace(include, include + '\n' + code);
}

/** The glow of a selected part sits on its contour, so its own color stays readable. */
const glowMain = /* glsl */ `
totalEmissiveRadiance *= 0.09 + 0.91 * pow( 1.0 - clamp( abs( dot( normalize( vViewPosition ), normal ) ), 0.0, 1.0 ), 4.0 );
`;

/** Adds a pattern to three's own physical shader, which keeps its lights, shadows and color handling. */
export function patchSurface(shader: Source, pattern: Pattern, clear: boolean) {

    if (clear) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', clearMain + '\n#include <opaque_fragment>');

    shader.fragmentShader = insert(shader.fragmentShader, 'emissivemap_fragment', glowMain);

    if (pattern === 'plain') return;

    const { pixelsPerMm, fits = 1, code } = patterns[pattern];

    shader.vertexShader = insert(insert(shader.vertexShader, 'common', vertexPars), 'begin_vertex', vertexMain);

    let fragment = shader.fragmentShader;

    fragment = insert(fragment, 'common', `#define PIXELS_PER_MM ${pixelsPerMm.toFixed(2)}\n#define FITS ${fits.toFixed(1)}\n${helpers}\n${code}`);
    fragment = insert(fragment, 'color_fragment', main);
    fragment = insert(fragment, 'roughnessmap_fragment', roughnessMain);
    fragment = insert(fragment, 'normal_fragment_maps', normalMain);
    fragment = insert(fragment, 'lights_physical_fragment', anisotropyMain);
    shader.fragmentShader = fragment;
}
