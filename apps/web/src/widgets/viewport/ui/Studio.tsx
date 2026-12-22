import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
    DirectionalLight,
    HalfFloatType,
    Mesh,
    MeshBasicMaterial,
    NoToneMapping,
    OrthographicCamera,
    PlaneGeometry,
    ShaderMaterial,
    Vector3,
    WebGLRenderTarget,
    type Group,
} from 'three';

import { createStudio, lamps } from '@/entities/assembly';

import { trackedOffset } from '../lib/tracking';

/** Reflections and soft light from all around, rendered once per theme. */
function Reflections({ dark }: { dark: boolean }) {

    const gl = useThree((state) => state.gl);

    const scene = useThree((state) => state.scene);

    const invalidate = useThree((state) => state.invalidate);

    useLayoutEffect(() => {

        let studio = createStudio(gl, dark);

        scene.environment = studio.texture;
        invalidate();

        // The browser may take the graphics card away; the map is the one thing three cannot restore.
        const restore = () => {

            studio = createStudio(gl, dark);
            scene.environment = studio.texture;
            invalidate();
        };

        gl.domElement.addEventListener('webglcontextrestored', restore);

        return () => {

            gl.domElement.removeEventListener('webglcontextrestored', restore);
            scene.environment = null;
            studio.dispose();
        };
    }, [gl, scene, invalidate, dark]);

    return null;
}

const key = new Vector3(...lamps.key.at);

/** The key light throws the shadows and follows a driving vehicle, so its shadow never leaves the light. */
function KeyLight({ dark, simple, scale }: { dark: boolean; simple: boolean; scale: number | undefined }) {

    const ref = useRef<DirectionalLight>(null);

    const offset = useMemo(() => new Vector3(), []);

    useFrame(() => {

        const light = ref.current;

        if (!light) return;

        trackedOffset(scale, offset);
        light.position.copy(key).add(offset);
        light.target.position.copy(offset);
        light.target.updateMatrixWorld();
    });

    return (
        <directionalLight
            ref={ref}
            castShadow
            position={key}
            intensity={dark ? lamps.key.dark : lamps.key.light}
            shadow-mapSize={simple ? [1024, 1024] : [2048, 2048]}
            shadow-bias={-0.0003}
            shadow-normalBias={0.02}
            shadow-radius={simple ? 1.5 : 3}
            shadow-camera-left={-6}
            shadow-camera-right={6}
            shadow-camera-top={6}
            shadow-camera-bottom={-6}
            shadow-camera-near={1}
            shadow-camera-far={26}
        />
    );
}

const blurFragment = /* glsl */ `
uniform sampler2D map;
uniform vec2 step_;
varying vec2 vUv;
void main() {
    float sum = 0.0;
    float total = 0.0;
    for (int i = -6; i <= 6; i++) {
        float weight = exp(-float(i * i) / 14.0);
        sum += texture2D(map, vUv + step_ * float(i)).a * weight;
        total += weight;
    }
    gl_FragColor = vec4(0.0, 0.0, 0.0, sum / total);
}`;

const copyVertex = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** Width of the shadowed floor and the height above it that still darkens it, in view units. */
const FLOOR = 15,
    REACH = 3;

/** Buffers and shaders of the contact shadow, kept while the model changes. */
function createContact(size: number) {

    const options = { type: HalfFloatType, depthBuffer: false };

    const near = new WebGLRenderTarget(size, size, options),
        far = new WebGLRenderTarget(size, size, options);

    // Looks up from below the floor: whatever hangs lowest covers the floor most.
    const camera = new OrthographicCamera(-FLOOR / 2, FLOOR / 2, FLOOR / 2, -FLOOR / 2, 0, REACH);

    const cover = new ShaderMaterial({
        vertexShader: 'varying float vHeight; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); vHeight = gl_Position.z * 0.5 + 0.5; }',
        fragmentShader: 'varying float vHeight; void main() { float close = 1.0 - vHeight; gl_FragColor = vec4(0.0, 0.0, 0.0, close * close * close); }',
        depthTest: false,
        depthWrite: false,
        transparent: true,
        side: 2,
    });

    cover.blending = 5;
    cover.blendEquation = 104;
    cover.blendSrc = 201;
    cover.blendDst = 201;

    const blur = new ShaderMaterial({
        vertexShader: copyVertex,
        fragmentShader: blurFragment,
        uniforms: { map: { value: null }, step_: { value: [0, 0] } },
        depthTest: false,
        depthWrite: false,
        blending: 0,
    });

    const quad = new Mesh(new PlaneGeometry(2, 2), blur);

    quad.frustumCulled = false;

    const plane = new Mesh(new PlaneGeometry(FLOOR, FLOOR), new MeshBasicMaterial({ map: near.texture, transparent: true, depthWrite: false, toneMapped: false }));

    return {
        near,
        far,
        camera,
        cover,
        blur,
        quad,
        plane,
        dispose: () => {

            near.dispose();
            far.dispose();
            cover.dispose();
            blur.dispose();
            quad.geometry.dispose();
            plane.geometry.dispose();
            plane.material.dispose();
        },
    };
}

interface ContactShadowProps {
    /** The drawn parts. */
    model: React.RefObject<Group | null>;
    /** Changes with the model or its visible parts. */
    version: unknown;
    /** Parts move on their own, so the shadow follows them every frame. */
    moving: boolean;
    height: number;
    dark: boolean;
    simple: boolean;
    scale: number | undefined;
}

/** The dark line where parts touch the floor. It is what makes a model stand instead of float. */
export function ContactShadow({ model, version, moving, height, dark, simple, scale }: ContactShadowProps) {

    const contact = useMemo(() => createContact(simple ? 256 : 512), [simple]);

    const pending = useRef(0);

    const offset = useMemo(() => new Vector3(), []);

    useEffect(() => () => contact.dispose(), [contact]);

    // The model glides into place after a change, so a few frames follow it.
    useEffect(() => {

        pending.current = 45;
    }, [version, contact, moving]);

    useFrame(({ gl, scene }) => {

        if (!model.current || (!moving && pending.current <= 0)) return;

        pending.current--;

        const { near, far, camera, cover, blur, quad, plane } = contact;

        trackedOffset(scale, offset);
        plane.position.set(offset.x, height, offset.z);
        camera.position.set(offset.x, 0, offset.z);
        camera.up.set(0, 0, 1);
        camera.lookAt(offset.x, 1, offset.z);
        camera.updateMatrixWorld();

        const before = {
            target: gl.getRenderTarget(),
            override: scene.overrideMaterial,
            environment: scene.environment,
            shadows: gl.shadowMap.autoUpdate,
            tone: gl.toneMapping,
            alpha: gl.getClearAlpha(),
        };

        // Only the parts: the floor, the grid and labels cast nothing.
        const others = scene.children.filter((child) => child.visible && child !== model.current);

        for (const child of others) child.visible = false;

        gl.shadowMap.autoUpdate = false;
        gl.toneMapping = NoToneMapping;
        gl.setClearAlpha(0);
        scene.overrideMaterial = cover;
        gl.setRenderTarget(near);
        gl.clear();
        gl.render(scene, camera);
        scene.overrideMaterial = before.override;

        for (const child of others) child.visible = true;

        // A wide blur for the penumbra, then a narrow one that hides its steps.
        for (const radius of [0.034, 0.014]) {

            for (const [from, to, x, y] of [
                [near, far, 1, 0],
                [far, near, 0, 1],
            ] as const) {

                blur.uniforms.map.value = from.texture;
                blur.uniforms.step_.value = [(x * radius) / 6, (y * radius) / 6];
                gl.setRenderTarget(to);
                gl.render(quad, camera);
            }
        }

        gl.setRenderTarget(before.target);
        gl.shadowMap.autoUpdate = before.shadows;
        gl.toneMapping = before.tone;
        gl.setClearAlpha(before.alpha);
    }, -1);

    return <primitive object={contact.plane} rotation-x={-Math.PI / 2} scale-y={-1} material-opacity={dark ? 0.85 : 0.42} />;
}

/** Light for the parts: a reflection map from all sides, one key light with shadows and a faint light from behind. */
export function Studio({ dark, simple, scale }: { dark: boolean; simple: boolean; scale: number | undefined }) {

    return (
        <>
            <Reflections dark={dark} />
            <KeyLight dark={dark} simple={simple} scale={scale} />
            <directionalLight position={lamps.rim.at} intensity={dark ? lamps.rim.dark : lamps.rim.light} />
        </>
    );
}
