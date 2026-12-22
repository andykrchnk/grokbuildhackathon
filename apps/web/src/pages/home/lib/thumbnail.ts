import {
    ACESFilmicToneMapping,
    AmbientLight,
    Box3,
    BufferGeometry,
    DirectionalLight,
    Float32BufferAttribute,
    Mesh,
    MeshPhysicalMaterial,
    PCFSoftShadowMap,
    PerspectiveCamera,
    PlaneGeometry,
    PMREMGenerator,
    Quaternion,
    Scene,
    ShadowMaterial,
    Sphere,
    SRGBColorSpace,
    Vector3,
    WebGLRenderer,
    type Texture,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

import { describeLook } from '@/entities/assembly';
import type { DesignPreview } from '@repo/types';

// One offscreen WebGL context renders every card's model into an image, one
// model at a time, and the image is cached by key. Cards never hold a live
// canvas: a home screen of thirty projects costs one context, not thirty.

export const THUMB_WIDTH = 640;
export const THUMB_HEIGHT = 400;

// The viewport's default camera direction.
const VIEW = new Vector3(4, 9, 10).normalize();

const FOV = 28;

let renderer: WebGLRenderer | null | undefined;

let environment: Texture | null = null;

function getRenderer() {

    if (renderer !== undefined) return renderer;

    try {

        const canvas = document.createElement('canvas');

        renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
        renderer.setPixelRatio(1);
        renderer.setSize(THUMB_WIDTH, THUMB_HEIGHT, false);
        renderer.setClearColor(0x000000, 0);
        renderer.outputColorSpace = SRGBColorSpace;
        renderer.toneMapping = ACESFilmicToneMapping;
        // Darker than the viewport: a small image on a card reads light parts
        // as blown out at the viewport's exposure.
        renderer.toneMappingExposure = 0.8;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = PCFSoftShadowMap;

        const pmrem = new PMREMGenerator(renderer);

        environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        pmrem.dispose();
        canvas.addEventListener('webglcontextlost', () => {

            renderer = undefined;
            environment = null;
        });
    } catch {

        renderer = null;
    }

    return renderer;
}

function geometryOf(part: DesignPreview['parts'][number]) {

    const geometry = new BufferGeometry();

    geometry.setAttribute(
        'position',
        new Float32BufferAttribute(
            part.mesh.vertices.flatMap(({ x, y, z }) => [x, y, z]),
            3,
        ),
    );
    geometry.setIndex(part.mesh.triangles.flat());

    const { rotation, position } = part.transform;

    geometry.applyQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w));
    geometry.translate(position.x, position.y, position.z);
    geometry.computeVertexNormals();

    return geometry;
}

/** Share of the frame the model's projected box may fill, per axis. */
const FILL = 0.84;

/**
 * Aims the camera along VIEW so the model's projected bounding box is
 * centred and fills FILL of the frame. Starts from the bounding sphere's fit
 * (always too loose) and corrects twice from the measured projection.
 */
function frame(camera: PerspectiveCamera, bounds: Box3, center: Vector3, radius: number) {

    const target = center.clone();

    let distance = radius / Math.sin(((FOV / 2) * Math.PI) / 180);

    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z));

    const right = new Vector3(),
        up = new Vector3();

    for (let pass = 0; pass < 3; pass++) {

        camera.position.copy(target).addScaledVector(VIEW, distance);
        camera.lookAt(target);
        camera.updateMatrixWorld();

        if (pass === 2) break;

        let minX = Infinity,
            maxX = -Infinity,
            minY = Infinity,
            maxY = -Infinity;

        for (const corner of corners) {

            const p = corner.clone().project(camera);

            minX = Math.min(minX, p.x);
            maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y);
            maxY = Math.max(maxY, p.y);
        }

        // Shift the target by the projected box's offset, in world units at
        // the target's depth, then scale the distance to the fill.
        const halfHeight = Math.tan(((FOV / 2) * Math.PI) / 180) * distance;

        right.setFromMatrixColumn(camera.matrixWorld, 0);
        up.setFromMatrixColumn(camera.matrixWorld, 1);
        target.addScaledVector(right, ((minX + maxX) / 2) * halfHeight * camera.aspect).addScaledVector(up, ((minY + maxY) / 2) * halfHeight);
        distance *= Math.max((maxX - minX) / 2, (maxY - minY) / 2) / FILL;
    }
}

function draw(model: DesignPreview): Promise<Blob> {

    const gl = getRenderer();

    if (!gl) return Promise.reject(new Error('WebGL is unavailable'));

    const scene = new Scene();

    scene.environment = environment;
    scene.environmentIntensity = 0.7;

    const disposables: { dispose: () => void }[] = [];

    const bounds = new Box3();

    model.parts.forEach((part, index) => {

        const geometry = geometryOf(part);

        // The viewport's look without its relief, which is finer than a pixel at this size.
        const { color, metalness, roughness, clearcoat, clearcoatRoughness, opacity } = describeLook(part.material, index);

        const material = new MeshPhysicalMaterial({ color, metalness, roughness, clearcoat, clearcoatRoughness, opacity, transparent: opacity < 1 });

        const mesh = new Mesh(geometry, material);

        mesh.castShadow = true;
        mesh.receiveShadow = true;
        scene.add(mesh);
        geometry.computeBoundingBox();

        if (geometry.boundingBox) bounds.union(geometry.boundingBox);
        disposables.push(geometry, material);
    });

    const sphere = bounds.getBoundingSphere(new Sphere());

    const radius = Math.max(sphere.radius, 1e-6);

    // A shadow-only floor under the model grounds it on the card's stage.
    const floor = new Mesh(new PlaneGeometry(radius * 8, radius * 8), new ShadowMaterial({ opacity: 0.22 }));

    floor.rotation.x = -Math.PI / 2;
    floor.position.y = bounds.min.y - radius * 0.002;
    floor.receiveShadow = true;
    scene.add(floor);
    disposables.push(floor.geometry, floor.material);

    const key = new DirectionalLight(0xffffff, 2.2);

    key.position.copy(sphere.center).add(new Vector3(3, 10, 4).normalize().multiplyScalar(radius * 4));
    key.target.position.copy(sphere.center);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0002;
    key.shadow.radius = 6;

    const extent = radius * 2.2;

    Object.assign(key.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: radius * 0.1, far: radius * 10 });
    key.shadow.camera.updateProjectionMatrix();

    const fill = new DirectionalLight(0xffffff, 1.4);

    fill.position.copy(sphere.center).add(new Vector3(-3, 5, -4));
    scene.add(new AmbientLight(0xffffff, 0.35), key, key.target, fill);

    const camera = new PerspectiveCamera(FOV, THUMB_WIDTH / THUMB_HEIGHT, radius * 0.05, radius * 20);

    frame(camera, bounds, sphere.center, radius);

    gl.render(scene, camera);

    return new Promise((resolve, reject) => {

        gl.domElement.toBlob((blob) => {

            disposables.forEach((item) => item.dispose());
            key.shadow.map?.dispose();

            if (blob) resolve(blob);
            else reject(new Error('The thumbnail could not be encoded'));
        }, 'image/png');
    });
}

const cache = new Map<string, Promise<string>>();

let queue: Promise<unknown> = Promise.resolve();

/**
 * An object URL for the model's thumbnail, rendered once per key. Renders
 * run one after another on the shared context, so cards scrolling into view
 * together never contend for it.
 */
export function renderThumbnail(key: string, model: DesignPreview): Promise<string> {

    const cached = cache.get(key);

    if (cached) return cached;

    const job = queue.then(() => draw(model)).then((blob) => URL.createObjectURL(blob));

    queue = job.catch(() => undefined);
    cache.set(key, job);
    job.catch(() => cache.delete(key));

    return job;
}
