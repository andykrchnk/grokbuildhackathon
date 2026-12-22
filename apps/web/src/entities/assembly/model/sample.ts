import { BufferAttribute, DirectionalLight, Mesh, PerspectiveCamera, Scene, SphereGeometry, WebGLRenderer, type MeshStandardMaterial } from 'three';

import { createStudio, lamps, studioToneMapping } from './studio.ts';
import { createSurfaces } from './surface.ts';

import type { Look } from './look.ts';

/** Radius of the ball in metres. Patterns are drawn on it as on a real part of this size. */
const RADIUS = 0.012;

function ball() {

    const geometry = new SphereGeometry(RADIUS, 64, 48);

    const position = geometry.getAttribute('position');

    const surface = new Float32Array(position.count * 4);

    // A ball turned around its upright axis, in the format of prepareMesh.
    for (let i = 0; i < position.count; i++) {

        surface.set([position.getY(i) * 1000, position.getZ(i) * 1000, position.getX(i) * 1000, 10 + (Math.log2(RADIUS * 3464) + 8) / 32], i * 4);
    }

    geometry.setAttribute('surface', new BufferAttribute(surface, 4));

    return geometry;
}

function createStage() {

    const renderer = new WebGLRenderer({ alpha: true, antialias: true });

    renderer.toneMapping = studioToneMapping();
    renderer.setClearAlpha(0);

    const scene = new Scene();

    const mesh = new Mesh(ball());

    const key = new DirectionalLight(),
        rim = new DirectionalLight();

    key.position.set(...lamps.key.at);
    rim.position.set(...lamps.rim.at);
    scene.add(mesh, key, rim);

    const camera = new PerspectiveCamera(20, 1, 0.01, 1);

    camera.position.set(0.02, 0.032, 0.06).setLength(RADIUS / Math.sin((9.7 * Math.PI) / 180));
    camera.lookAt(0, 0, 0);

    const surfaces = createSurfaces({ simple: false });

    const studios = new Map<boolean, ReturnType<typeof createStudio>>();

    return async (canvas: HTMLCanvasElement, look: Look, size: number, dark: boolean) => {

        const pixels = Math.round(size * Math.min(3, Math.max(2, window.devicePixelRatio)));

        const studio = studios.get(dark) ?? createStudio(renderer, dark);

        studios.set(dark, studio);
        scene.environment = studio.texture;
        key.intensity = dark ? lamps.key.dark : lamps.key.light;
        rim.intensity = dark ? lamps.rim.dark : lamps.rim.light;
        surfaces.resize(size);
        surfaces.sweep();
        mesh.material = surfaces.face(look, 'none') as MeshStandardMaterial;

        // Shaders compile in the background; the page stays responsive on the first look.
        await renderer.compileAsync(scene, camera);

        renderer.setSize(pixels, pixels, false);
        renderer.render(scene, camera);

        const context = canvas.getContext('2d');

        canvas.width = canvas.height = pixels;
        // In the same task as the render, or the picture is gone.
        context?.drawImage(renderer.domElement, 0, 0);
    };
}

let stage: ReturnType<typeof createStage> | undefined;

const queue = new Map<HTMLCanvasElement, () => Promise<void>>();

let working = false;

async function work() {

    if (working) return;
    working = true;

    for (let next = queue.entries().next(); !next.done; next = queue.entries().next()) {

        const [canvas, draw] = next.value;

        queue.delete(canvas);

        // Without WebGL the plain color stays in place.
        await draw().catch(() => undefined);
    }

    working = false;
}

/** Draws a look on a ball. Requests queue up, and a newer one for the same canvas replaces the older. */
export function drawSample(canvas: HTMLCanvasElement, look: Look, size: number, dark: boolean) {

    return new Promise<void>((done) => {

        queue.set(canvas, async () => {

            stage ??= createStage();
            await stage(canvas, look, size, dark);
            done();
        });
        void work();
    });
}
