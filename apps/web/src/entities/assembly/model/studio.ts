import {
    BackSide,
    BufferAttribute,
    CustomToneMapping,
    Mesh,
    MeshBasicMaterial,
    PlaneGeometry,
    PMREMGenerator,
    Scene,
    ShaderChunk,
    SphereGeometry,
    Vector3,
    type Texture,
    type WebGLRenderer,
} from 'three';

const curve = /* glsl */ `
vec3 CustomToneMapping( vec3 color ) {
    color *= toneMappingExposure;
    float peak = max( color.r, max( color.g, color.b ) );
    if ( peak <= 0.72 ) return color;
    float rolled = 0.72 + 0.28 * ( 1.0 - exp( -( peak - 0.72 ) / 0.42 ) );
    float bleach = 1.0 - 1.0 / ( 0.14 * ( peak - rolled ) + 1.0 );
    return mix( color * ( rolled / peak ), vec3( rolled ), bleach );
}`;

/**
 * Film curves shift colors, and here a part should show the color chosen for it. This curve
 * leaves everything up to a bright white alone and only rolls highlights off, keeping their
 * hue. Call it before the first shader compiles, and give the result to the renderer.
 */
export function studioToneMapping() {

    ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace('vec3 CustomToneMapping( vec3 color ) { return color; }', curve);

    return CustomToneMapping;
}

/** The two lamps beside the reflection map: position and brightness per theme. */
export const lamps = {
    key: { at: [-4.6, 10.5, 5.4], dark: 1.45, light: 1.25 },
    rim: { at: [5.5, 3.5, -7], dark: 0.7, light: 0.4 },
} as const;

interface Mood {
    top: number;
    horizon: number;
    floor: number;
    /** Brightness of the light panels. */
    panels: number;
    /** Brightness of the cards near the floor. */
    cards: number;
}

// The room around the part, which is what metal and gloss show. The floor follows the stage,
// so a polished part looks as if it stood on it.
const moods: Record<'dark' | 'light', Mood> = {
    dark: { top: 0.4, horizon: 0.3, floor: 0.13, panels: 0.6, cards: 1.25 },
    light: { top: 0.56, horizon: 0.46, floor: 0.34, panels: 0.52, cards: 1.4 },
};

interface Panel {
    at: [number, number, number];
    width: number;
    height: number;
    brightness: number;
    card?: boolean;
}

/** Every panel faces the part. */
const panels: Panel[] = [
    // Large key panel above the viewer's left shoulder.
    { at: [-3.4, 6.2, 4.2], width: 5.6, height: 4.2, brightness: 4.2 },
    // Overhead strip that draws the long highlight on shafts and tubes.
    { at: [1.6, 7.6, -1.2], width: 8.5, height: 1.5, brightness: 4.6 },
    // Tall strips left and right that outline the sides.
    { at: [-8.2, 2.2, -1.4], width: 1.7, height: 6, brightness: 5.2 },
    { at: [8.2, 2.6, 0.6], width: 2.2, height: 6, brightness: 3.4 },
    // Low rim panel behind the part.
    { at: [2.4, 2.3, -8.4], width: 7.5, height: 1.7, brightness: 3 },
    // Upright parts are mostly seen from above, where their sides mirror the floor. Bright
    // cards beside a black one put the contrast there that makes metal look like metal.
    { at: [-6.4, -4.6, 3.4], width: 2.4, height: 7, brightness: 1.5, card: true },
    { at: [-0.6, -5.4, 6.6], width: 2.6, height: 7, brightness: 0.02, card: true },
    { at: [3.4, -5, 6], width: 1.5, height: 7, brightness: 1.9, card: true },
    { at: [7.6, -4.4, -0.6], width: 3, height: 7, brightness: 0.7, card: true },
];

function smooth(edge0: number, edge1: number, x: number) {

    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));

    return t * t * (3 - 2 * t);
}

function room({ top, horizon, floor }: Mood) {

    const geometry = new SphereGeometry(20, 32, 48);

    const position = geometry.getAttribute('position');

    const colors = new Float32Array(position.count * 3);

    for (let i = 0; i < position.count; i++) {

        const height = position.getY(i) / 20;

        const value = height > 0 ? horizon + (top - horizon) * smooth(0, 0.85, height) : horizon + (floor - horizon) * smooth(0, 0.28, -height);

        // Slightly cool above and warm below keeps greys from looking dead.
        const cool = 0.02 * height;

        colors.set([value * (1 - cool), value, value * (1 + cool)], i * 3);
    }

    geometry.setAttribute('color', new BufferAttribute(colors, 3));

    return new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, side: BackSide, toneMapped: false }));
}

function panel({ at: [x, y, z], width, height, brightness, card }: Panel, mood: Mood) {

    const light = brightness * (card ? mood.cards : mood.panels);

    const geometry = new PlaneGeometry(width, height, 24, 24);

    const uv = geometry.getAttribute('uv');

    const colors = new Float32Array(uv.count * 4);

    for (let i = 0; i < uv.count; i++) {

        // A soft border, like a diffuser: hard rectangles read as windows, not as light.
        const edge = Math.min(uv.getX(i), 1 - uv.getX(i), uv.getY(i), 1 - uv.getY(i));

        colors.set([light, light, light, smooth(0, card ? 0.4 : 0.16, edge)], i * 4);
    }

    geometry.setAttribute('color', new BufferAttribute(colors, 4));

    const mesh = new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, transparent: true, toneMapped: false }));

    mesh.position.set(x, y, z);
    mesh.lookAt(new Vector3());

    return mesh;
}

/** Renders the studio once into a reflection map for `scene.environment`. */
export function createStudio(renderer: WebGLRenderer, dark: boolean): { texture: Texture; dispose: () => void } {

    const mood = moods[dark ? 'dark' : 'light'];

    const scene = new Scene();

    scene.add(room(mood), ...panels.map((each) => panel(each, mood)));

    const generator = new PMREMGenerator(renderer);

    const target = generator.fromScene(scene, 0.01, 0.1, 60);

    generator.dispose();
    scene.traverse((object) => {

        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        (object.material as MeshBasicMaterial).dispose();
    });

    return { texture: target.texture, dispose: () => target.dispose() };
}
