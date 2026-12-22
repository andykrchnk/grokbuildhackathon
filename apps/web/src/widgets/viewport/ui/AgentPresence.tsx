import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
    type BufferGeometry,
    Color,
    DepthTexture,
    Matrix4,
    Mesh,
    NearestFilter,
    type Object3D,
    PlaneGeometry,
    Scene,
    ShaderMaterial,
    Vector2,
    Vector3,
    Vector4,
    WebGLRenderTarget,
} from 'three';

import type { prepareModel } from '@/entities/assembly';
import { identify, memberColor, memberInk, memberShade, placeCallouts, roleIcon, useSpotlight, type Box, type Identity } from '@/entities/team';
import { useLiveTeam } from '@/features/send-prompt';
import { useTheme } from '@/shared/components/theme';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';

// Who works where. An agent's tag stands beside the model like a balloon on a CAD drawing,
// with a line to the part it works on, and that part has an outline in the agent's color.
// Nothing here exists while no team works and no member is picked in the team panel, and
// nothing changes a part's own mesh or material.

type Prepared = ReturnType<typeof prepareModel>;

interface Tag {
    member: Identity;
    /** The parts it works on; the tag points at the first one that is shown. */
    parts: readonly string[];
    doing: string;
}

/** Seconds a tag's line takes from one part to the next: further than anything in a panel travels. */
const TRAVEL = 0.45;

/** Seconds between new places for the tags; they glide in between. */
const PLACE_EVERY = 0.08;

/** Seconds between looks at the tools over the canvas. */
const LOOK_EVERY = 0.3;

/** Distance of a tag from the edge of the canvas, like every tool. */
const EDGE = 12;

// The axis gizmo is drawn in the canvas, so it is not among the tools found on the page.
const gizmoBoxes = {
    'bottom-right': ({ width, height }: Size): Box => ({ left: width - 116, top: height - 116, right: width, bottom: height }),
    'top-left': (): Box => ({ left: 0, top: 64, right: 104, bottom: 168 }),
};

type Size = { width: number; height: number };

const scratch = { a: new Vector3(), b: new Vector3(), c: new Vector3(), normal: new Vector3(), edge: new Vector3(), corner: new Vector3(), matrix: new Matrix4() };

const surfacePoints = new WeakMap<BufferGeometry, Vector3>();

/** The side a design is first seen from: above, in front and a little to the right. */
const SEEN = new Vector3(4, 9, 10).normalize();

/** Pixels between the ends of two lines on one part. */
const SPREAD = 9;

/**
 * A point on the part for a line to end at. The middle itself is a hole in a ring and air
 * in a frame, so it is the middle of a triangle: one near the center, on a large flat face
 * rather than inside a bore, and on the side that is seen first.
 */
function surfacePoint(geometry: BufferGeometry) {

    const known = surfacePoints.get(geometry);

    if (known) return known;

    const { a, b, c, normal, edge } = scratch;

    const position = geometry.getAttribute('position');

    const index = geometry.getIndex();

    const corners = index ? index.count : position.count;

    if (!geometry.boundingBox) geometry.computeBoundingBox();

    const middle = geometry.boundingBox!.getCenter(new Vector3());

    const size = geometry.boundingBox!.getSize(new Vector3()).length() || 1;

    const best = middle.clone();

    let nearest = Infinity;

    // A fine mesh has far more triangles than it takes to find a good point.
    const step = 3 * Math.max(1, Math.ceil(corners / 3 / 4000));

    for (let i = 0; i + 2 < corners; i += step) {

        a.fromBufferAttribute(position, index ? index.getX(i) : i);
        b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1);
        c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2);
        normal.subVectors(b, a).cross(edge.subVectors(c, a));

        const area = normal.length() / 2;

        normal.normalize();

        const center = a.add(b).add(c).divideScalar(3);

        const distance = (center.distanceTo(middle) - 0.6 * Math.sqrt(area)) / size - 0.15 * normal.dot(SEEN);

        if (distance >= nearest) continue;

        nearest = distance;
        best.copy(center);
    }

    surfacePoints.set(geometry, best);

    return best;
}

function isShown(object: Object3D) {

    for (let node: Object3D | null = object; node; node = node.parent) if (!node.visible) return false;

    return true;
}

/** Finds the drawn mesh of a part, whatever the scene wraps it in. */
function usePartMeshes(prepared: Prepared) {

    const scene = useThree((state) => state.scene);

    return useMemo(() => {

        const ids = new Map(prepared.parts.map(({ id, geometry }) => [geometry as BufferGeometry, id]));

        const meshes = new Map<string, Mesh>();

        let searched = -Infinity;

        const search = () => {

            searched = performance.now();
            meshes.clear();
            scene.traverse((object) => {

                const id = object instanceof Mesh ? ids.get(object.geometry as BufferGeometry) : undefined;

                // The stress test draws on the same shape, inside the part, which comes first.
                if (id !== undefined && !meshes.has(id)) meshes.set(id, object as Mesh);
            });
        };

        const find = (id: string) => {

            // Parts mount after this list changes, and a sketch can lose them again.
            if (!meshes.get(id)?.parent && performance.now() - searched > 250) search();

            return meshes.get(id);
        };

        return { find, all: () => prepared.parts.flatMap(({ id }) => find(id) ?? []) };
    }, [prepared, scene]);
}

type PartMeshes = ReturnType<typeof usePartMeshes>;

// ─── Outlines ───────────────────────────────────────────────────────────────

// Only the main camera draws this layer: the contact shadow looks at the whole scene from below.
const LAYER = 1;

/** At most this many agents share the outline of one part. */
const SHARED = 4;

const MAX_COLORS = 8;

const maskVertex = /* glsl */ `
    void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;

const maskFragment = /* glsl */ `
    uniform vec4 owners;

    void main() {
        gl_FragColor = owners;
    }
`;

const outlineVertex = /* glsl */ `
    uniform vec4 area;
    varying vec2 vPlace;

    void main() {
        vec2 place = mix(area.xy, area.zw, uv);
        vPlace = place * 0.5 + 0.5;
        gl_Position = vec4(place, 0.0, 1.0);
    }
`;

// The line runs outside the part, on whatever is behind it, so the part keeps its own look.
// Where parts of different agents meet, the one in front has a thin line on its own edge.
const outlineFragment = /* glsl */ `
    uniform sampler2D mask;
    uniform sampler2D depths;
    uniform vec2 texel;
    uniform float unit;
    uniform float ratio;
    uniform vec4 colors[${MAX_COLORS}];
    varying vec2 vPlace;

    vec4 ink(vec4 owners) {
        float count = 0.0;

        for (int i = 0; i < 4; i++) count += step(0.03, owners[i]);

        // Agents on one part take turns along its line.
        float turn = floor(mod((gl_FragCoord.x + gl_FragCoord.y) / ratio, 9.0 * max(count, 1.0)) / 9.0);
        int owner = int(floor(owners[int(turn)] * 15.0 + 0.5)) - 1;

        return colors[clamp(owner, 0, ${MAX_COLORS - 1})];
    }

    void main() {
        vec4 here = vec4(0.0);
        float inside = 0.0;

        for (int i = 0; i < 4; i++) {
            vec2 corner = vec2(i < 2 ? -0.25 : 0.25, i == 0 || i == 2 ? -0.25 : 0.25) / ratio * unit;
            vec4 sampled = texture2D(mask, vPlace + corner * texel);

            if (sampled.r > 0.0) {
                inside += 0.25;
                here = sampled;
            }
        }

        vec4 near = vec4(0.0);
        float hits = 0.0;
        float border = 0.0;
        float depth = texture2D(depths, vPlace).r;

        for (int i = 0; i < 16; i++) {
            float angle = float(i) * 0.39269908;
            vec2 way = vec2(cos(angle), sin(angle)) * unit * texel;
            vec4 far = texture2D(mask, vPlace + way * 2.5);

            if (far.r > 0.0) {
                hits += 1.0;
                near = far;
            }

            vec2 beside = vPlace + way * 1.5;
            vec4 close = texture2D(mask, beside);

            if (close.r > 0.0 && distance(close, here) > 0.03 && depth < texture2D(depths, beside).r) border = 1.0;
        }

        float outer = (1.0 - inside) * smoothstep(0.0, 0.25, hits / 16.0);
        float inner = inside * border * 0.9 * step(1.0, inside);
        vec4 color = ink(inner > 0.0 ? here : near);

        gl_FragColor = vec4(color.rgb, color.a * max(outer, inner));
        if (gl_FragColor.a < 0.004) discard;
    }
`;

/** A theme color as the screen shows it; the line skips the scene's lighting and color management. */
function screenColor(hex: string) {

    return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
}

interface OutlinesProps {
    meshes: PartMeshes;
    /** Positions of the agents on each part. */
    owners: ReadonlyMap<string, readonly number[]>;
}

// The outlined parts are drawn flat into a picture of their own, and a second pass draws a
// line around what it finds there. It has the same width at any zoom, needs nothing from
// the mesh, and shows through whatever stands in front: an agent often works inside a housing.
function Outlines({ meshes, owners }: OutlinesProps) {

    const { gl, camera, size } = useThree();

    const { dark } = useTheme();

    const pass = useMemo(() => {

        const target = new WebGLRenderTarget(1, 1, { minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false, depthTexture: new DepthTexture(1, 1) });

        const uniforms = {
            mask: { value: target.texture },
            depths: { value: target.depthTexture },
            area: { value: new Vector4() },
            texel: { value: new Vector2() },
            unit: { value: 1 },
            ratio: { value: 1 },
            colors: { value: Array.from({ length: MAX_COLORS }, () => new Vector4()) },
        };

        const quad = new Mesh(
            new PlaneGeometry(2, 2),
            new ShaderMaterial({
                vertexShader: outlineVertex,
                fragmentShader: outlineFragment,
                uniforms,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                toneMapped: false,
            }),
        );

        quad.layers.set(LAYER);
        quad.frustumCulled = false;
        quad.renderOrder = 1000;

        return { target, uniforms, quad, scene: new Scene(), buffer: new Vector2() };
    }, []);

    useEffect(() => {

        camera.layers.enable(LAYER);

        return () => camera.layers.disable(LAYER);
    }, [camera]);

    useEffect(
        () => () => {

            pass.target.depthTexture?.dispose();
            pass.target.dispose();
            pass.quad.geometry.dispose();
            pass.quad.material.dispose();
        },
        [pass],
    );

    const stencils = useMemo(() => new Map<string, Mesh<BufferGeometry, ShaderMaterial>>(), []);

    useEffect(
        () => () => {

            for (const stencil of stencils.values()) stencil.material.dispose();
        },
        [stencils],
    );

    // An agent's line fades in on each new set of parts.
    const shown = useRef(new Map<number, { parts: string; alpha: number }>());

    useFrame((_, delta) => {

        const { target, uniforms, quad, scene, buffer } = pass;

        const positions = [...owners.values()]
            .flat()
            .filter((position, index, all) => all.indexOf(position) === index)
            .slice(0, MAX_COLORS);

        const { corner, matrix } = scratch;

        const area = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

        camera.updateMatrixWorld();
        matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

        for (const [id, stencil] of stencils)
            if (!owners.has(id)) {

                scene.remove(stencil);
                stencil.material.dispose();
                stencils.delete(id);
            }

        for (const [id, agents] of owners) {

            const mesh = meshes.find(id);

            let stencil = stencils.get(id);

            if (!stencil) {

                const material = new ShaderMaterial({ vertexShader: maskVertex, fragmentShader: maskFragment, uniforms: { owners: { value: new Vector4() } }, side: 2 });

                stencil = new Mesh<BufferGeometry, ShaderMaterial>(undefined, material);
                stencil.matrixAutoUpdate = false;
                stencil.matrixWorldAutoUpdate = false;
                stencil.frustumCulled = false;
                stencils.set(id, stencil);
                scene.add(stencil);
            }

            stencil.visible = Boolean(mesh && isShown(mesh));

            if (!mesh || !stencil.visible) continue;

            mesh.updateWorldMatrix(true, false);
            stencil.geometry = mesh.geometry as BufferGeometry;
            stencil.matrixWorld.copy(mesh.matrixWorld);

            const code = agents.slice(0, SHARED).map((position) => (positions.indexOf(position) + 1) / 15);

            (stencil.material.uniforms.owners!.value as Vector4).set(code[0] ?? 0, code[1] ?? 0, code[2] ?? 0, code[3] ?? 0);

            if (!stencil.geometry.boundingBox) stencil.geometry.computeBoundingBox();

            const { min, max } = stencil.geometry.boundingBox!;

            for (let i = 0; i < 8; i++) {

                corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(mesh.matrixWorld);

                const behind = corner.clone().applyMatrix4(camera.matrixWorldInverse).z > -0.01;

                corner.applyMatrix4(matrix);

                // A corner behind the camera has no place on the screen; the pass then covers it all.
                if (behind) Object.assign(area, { left: -1, top: -1, right: 1, bottom: 1 });
                else {

                    area.left = Math.min(area.left, corner.x);
                    area.right = Math.max(area.right, corner.x);
                    area.top = Math.min(area.top, corner.y);
                    area.bottom = Math.max(area.bottom, corner.y);
                }
            }
        }

        // Only the outlined parts and room for their line are drawn, never the whole canvas.
        const margin = { x: 8 / size.width, y: 8 / size.height };

        const left = Math.max(-1, area.left - margin.x),
            right = Math.min(1, area.right + margin.x),
            bottom = Math.max(-1, area.top - margin.y),
            top = Math.min(1, area.bottom + margin.y);

        quad.visible = right > left && top > bottom;

        if (!quad.visible) return;

        uniforms.area.value.set(left, bottom, right, top);

        for (const [index, position] of positions.entries()) {

            const parts = [...owners].flatMap(([id, agents]) => (agents.includes(position) ? id : [])).join(' ');

            const before = shown.current.get(position);

            const alpha = before?.parts === parts ? Math.min(1, before.alpha + delta / spring.slow.duration) : 0;

            shown.current.set(position, { parts, alpha });

            const [r, g, b] = screenColor(memberShade(position)[dark ? 'dark' : 'light']);

            uniforms.colors.value[index]!.set(r, g, b, alpha);
        }

        for (const position of shown.current.keys()) if (!positions.includes(position)) shown.current.delete(position);

        // Two samples per point on a plain screen keep the line as smooth as on a dense one.
        const ratio = gl.getPixelRatio();

        const scale = ratio < 1.5 ? 2 : 1;

        gl.getDrawingBufferSize(buffer).multiplyScalar(scale).floor();

        if (target.width !== buffer.x || target.height !== buffer.y) target.setSize(buffer.x, buffer.y);

        uniforms.texel.value.set(1 / buffer.x, 1 / buffer.y);
        uniforms.unit.value = ratio * scale;
        uniforms.ratio.value = ratio;

        const before = { target: gl.getRenderTarget(), color: gl.getClearColor(new Color()), alpha: gl.getClearAlpha() };

        // An empty point is all zeros: anything else would read as an agent.
        gl.setClearColor(0x000000, 0);
        gl.setRenderTarget(target);
        gl.clear();
        gl.render(scene, camera);
        gl.setRenderTarget(before.target);
        gl.setClearColor(before.color, before.alpha);
    });

    return <primitive object={pass.quad} dispose={null} />;
}

// ─── Tags ───────────────────────────────────────────────────────────────────

/** What moves a tag from frame to frame, kept out of React. */
interface Marker {
    root: HTMLElement;
    label: HTMLElement;
    lines: SVGPathElement[];
    dot: SVGCircleElement;
    part?: string;
    /** The end of the line on screen. */
    point: { x: number; y: number };
    /** Where the line came from when its part changed, and how far it is on its way. */
    from: { x: number; y: number };
    way: number;
    /** Sideways from the point of its part, when other lines end there too. */
    aside: number;
    asideWant: number;
    /** Measured when the tag gets a place: asking on every frame would lay out the page each time. */
    size: { width: number; height: number };
    at?: { x: number; y: number };
    want?: { x: number; y: number };
}

/** By member. The canvas and the page are two React trees; this is what they share. */
const markers = new Map<string, Marker>();

function TagView({ tag }: { tag: Tag }) {

    const { member, doing } = tag;

    const root = useRef<HTMLDivElement>(null);

    const label = useRef<HTMLDivElement>(null);

    const halo = useRef<SVGPathElement>(null);

    const line = useRef<SVGPathElement>(null);

    const dot = useRef<SVGCircleElement>(null);

    useLayoutEffect(() => {

        if (!root.current || !label.current || !halo.current || !line.current || !dot.current) return;

        const marker: Marker = {
            root: root.current,
            label: label.current,
            lines: [halo.current, line.current],
            dot: dot.current,
            point: { x: 0, y: 0 },
            from: { x: 0, y: 0 },
            way: 1,
            aside: 0,
            asideWant: 0,
            size: { width: 0, height: 0 },
        };

        markers.set(member.name, marker);

        return () => {

            if (markers.get(member.name) === marker) markers.delete(member.name);
        };
    }, [member.name]);

    const Icon = roleIcon(member.role);

    const color = memberColor(member.position);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: spring.moderate.exit }}
            transition={spring.moderate}
            className="absolute inset-0"
        >
            {/* Hidden until it has a place; a hidden part or one off screen hides it again. */}
            <div ref={root} style={{ opacity: 0 }} className="absolute inset-0 transition-opacity duration-160">
                <svg className="absolute inset-0 size-full overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round">
                    <path ref={halo} stroke="var(--stage)" strokeWidth={4} opacity={0.7} />
                    <path ref={line} stroke={color} strokeWidth={1.5} />
                    <circle ref={dot} r={3.5} fill={color} stroke="var(--stage)" strokeWidth={1.5} />
                </svg>
                <div
                    ref={label}
                    className={cn(
                        'glass glass-dense absolute top-0 left-0 z-10 flex h-6 w-max max-w-80 items-center overflow-hidden rounded-lg text-foreground shadow-surface-4 will-change-transform',
                        typeClass('caption'),
                    )}
                >
                    <span className="flex h-full shrink-0 items-center gap-1.5 pr-2 pl-1.5" style={{ backgroundColor: color, color: memberInk }}>
                        <Icon size={13} strokeWidth={2} />
                        <span className="max-w-32 truncate" style={{ fontVariationSettings: fontWeights.semibold }}>
                            {member.name}
                        </span>
                    </span>
                    {doing && <span className="hidden min-w-0 truncate px-2 @min-[900px]:block">{doing}</span>}
                </div>
            </div>
        </motion.div>
    );
}

const ease = (way: number) => (way < 0.5 ? 4 * way ** 3 : 1 - (-2 * way + 2) ** 3 / 2);

interface TagMotionProps {
    tags: readonly Tag[];
    meshes: PartMeshes;
    gizmo: keyof typeof gizmoBoxes;
}

/** Keeps every tag beside the model and its line on the part, without a render per frame. */
function TagMotion({ tags, meshes, gizmo }: TagMotionProps) {

    const { gl, camera, size } = useThree();

    const reduced = useReducedMotion() ?? false;

    const clock = useRef({ place: Infinity, look: Infinity, tools: [] as Box[] });

    useFrame((_, delta) => {

        const { a, corner, matrix } = scratch;

        const { width, height } = size;

        camera.updateMatrixWorld();
        matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

        const toScreen = (point: Vector3) => {

            point.applyMatrix4(matrix);

            return { x: (point.x * 0.5 + 0.5) * width, y: (0.5 - point.y * 0.5) * height, ahead: point.z > -1 && point.z < 1 };
        };

        const shown: { tag: Tag; marker: Marker }[] = [];

        for (const tag of tags) {

            const marker = markers.get(tag.member.name);

            if (!marker) continue;

            const part = tag.parts.find((id) => {

                const mesh = meshes.find(id);

                return mesh && isShown(mesh);
            });

            const mesh = part === undefined ? undefined : meshes.find(part);

            let spot: ReturnType<typeof toScreen> | undefined;

            if (mesh) {

                mesh.updateWorldMatrix(true, false);
                spot = toScreen(a.copy(surfacePoint(mesh.geometry as BufferGeometry)).applyMatrix4(mesh.matrixWorld));
            }

            const visible = Boolean(spot?.ahead && spot.x > 0 && spot.y > 0 && spot.x < width && spot.y < height);

            marker.root.style.opacity = visible ? '1' : '0';

            if (!visible || !spot) {

                // It appears in place next time instead of flying in from here.
                marker.part = undefined;
                marker.at = undefined;

                continue;
            }

            if (marker.part !== part) {

                marker.way = marker.part === undefined || reduced ? 1 : 0;
                marker.from = { ...marker.point };
                marker.part = part;
            }

            marker.way = Math.min(1, marker.way + delta / TRAVEL);

            marker.aside += (marker.asideWant - marker.aside) * (marker.at && !reduced ? 1 - Math.exp(-13 * delta) : 1);

            const way = ease(marker.way);

            marker.point = { x: marker.from.x + (spot.x + marker.aside - marker.from.x) * way, y: marker.from.y + (spot.y - marker.from.y) * way };
            shown.push({ tag, marker });
        }

        if (shown.length === 0) return;

        const time = clock.current;

        time.look += delta;
        time.place += delta;

        if (time.look >= LOOK_EVERY) {

            time.look = 0;

            const canvas = gl.domElement.getBoundingClientRect();

            // Every tool that floats over the canvas is made of glass (see DESIGN.md).
            time.tools = [...(gl.domElement.closest('main') ?? document).querySelectorAll('.glass')]
                .filter((element) => !element.closest('[data-agent-tags]'))
                .map((element) => element.getBoundingClientRect())
                .filter((box) => box.width > 0)
                .map((box) => ({ left: box.left - canvas.left, top: box.top - canvas.top, right: box.right - canvas.left, bottom: box.bottom - canvas.top }));

            time.tools.push(gizmoBoxes[gizmo](size));
        }

        if (time.place >= PLACE_EVERY || shown.some(({ marker }) => !marker.at)) {

            time.place = 0;

            const model: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

            for (const mesh of meshes.all()) {

                if (!isShown(mesh)) continue;

                const box = (mesh.geometry as BufferGeometry).boundingBox;

                if (!box) continue;

                for (let i = 0; i < 8; i++) {

                    const place = toScreen(corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(mesh.matrixWorld));

                    if (!place.ahead) continue;

                    model.left = Math.min(model.left, place.x);
                    model.right = Math.max(model.right, place.x);
                    model.top = Math.min(model.top, place.y);
                    model.bottom = Math.max(model.bottom, place.y);
                }
            }

            for (const { marker } of shown) marker.size = { width: marker.label.offsetWidth, height: marker.label.offsetHeight };

            const places = placeCallouts(
                shown.map(({ tag, marker }) => ({
                    key: tag.member.name,
                    ...marker.point,
                    ...marker.size,
                    ...(marker.want ? { at: marker.want } : {}),
                })),
                { frame: { left: EDGE, top: EDGE, right: width - EDGE, bottom: height - EDGE }, model, obstacles: time.tools },
            );

            for (const { tag, marker } of shown) marker.want = places.get(tag.member.name);

            // Lines that end on one part stand next to each other, in the order of their tags.
            for (const { marker } of shown) {

                const same = shown.map((item) => item.marker).filter(({ part }) => part === marker.part);

                const before = same.filter(
                    (other) => (other.want?.x ?? 0) < (marker.want?.x ?? 0) || (other.want?.x === marker.want?.x && same.indexOf(other) < same.indexOf(marker)),
                );

                marker.asideWant = (before.length - (same.length - 1) / 2) * SPREAD;
            }
        }

        for (const { marker } of shown) {

            const { label, lines, dot, point, want } = marker;

            if (!want) continue;

            const pull = !marker.at || reduced ? 1 : 1 - Math.exp(-13 * delta);

            const at = marker.at ?? want;

            marker.at = { x: at.x + (want.x - at.x) * pull, y: at.y + (want.y - at.y) * pull };

            const { x, y } = marker.at;

            const { width: labelWidth, height: labelHeight } = marker.size;

            label.style.transform = 'translate3d(' + Math.round(x * 2) / 2 + 'px,' + Math.round(y * 2) / 2 + 'px,0)';

            const aside = Math.max(x - point.x, point.x - x - labelWidth);

            const apart = Math.max(y - point.y, point.y - y - labelHeight);

            // The line leaves the tag level, like a leader on a drawing, then goes to the part.
            // A part that is more below or above than beside gets it from that edge instead.
            const level = aside > 0 && aside > apart;

            const left = x > point.x;

            const start = level
                ? { x: left ? x : x + labelWidth, y: y + labelHeight / 2 }
                : { x: Math.max(x + 10, Math.min(x + labelWidth - 10, point.x)), y: point.y > y ? y + labelHeight : y };

            const path = 'M' + start.x + ' ' + start.y + (level ? (left ? 'h-10' : 'h10') : '') + 'L' + point.x + ' ' + point.y;

            for (const line of lines) line.setAttribute('d', path);
            dot.setAttribute('cx', String(point.x));
            dot.setAttribute('cy', String(point.y));
        }
    });

    return null;
}

// ─── Presence ───────────────────────────────────────────────────────────────

/** Agents at work on parts of the model. */
function useTags() {

    const team = useLiveTeam();

    return useMemo(() => {

        const who = identify(team);

        return team
            .filter(({ status, focus }) => (status === 'working' || status === 'waiting') && focus.length > 0)
            .map(({ name, status, focus, doing, waitingFor }): Tag => ({
                member: who(name),
                parts: focus,
                doing: status === 'waiting' ? (waitingFor ? 'Waiting for ' + waitingFor : 'Waiting for an answer') : (doing ?? ''),
            }));
    }, [team]);
}

/** The tags themselves, on the page over the canvas and under every tool. */
export function AgentTags() {

    const tags = useTags();

    return (
        // The team panel says the same in words, so this stays a picture for screen readers.
        <div aria-hidden data-agent-tags className="pointer-events-none @container absolute inset-0 isolate overflow-hidden">
            <AnimatePresence>
                {tags.map((tag) => (
                    <TagView key={tag.member.name} tag={tag} />
                ))}
            </AnimatePresence>
        </div>
    );
}

export interface AgentPresenceProps {
    prepared: Prepared;
    gizmo: keyof typeof gizmoBoxes;
}

function Presence({ prepared, gizmo, tags, owners }: AgentPresenceProps & { tags: readonly Tag[]; owners: ReadonlyMap<string, readonly number[]> }) {

    const meshes = usePartMeshes(prepared);

    return (
        <>
            <Outlines meshes={meshes} owners={owners} />
            <TagMotion tags={tags} meshes={meshes} gizmo={gizmo} />
        </>
    );
}

/** In the canvas: outlines around the parts agents work on, and around those of the member picked in the team panel. */
export function AgentPresence({ prepared, gizmo }: AgentPresenceProps) {

    const tags = useTags();

    const picked = useSpotlight((state) => state.member);

    const owners = useMemo(() => {

        const found = new Map<string, number[]>();

        const claims = [...tags.map(({ member, parts }) => ({ position: member.position, parts })), ...(picked ? [picked] : [])];

        for (const { position, parts } of claims) for (const id of parts) if (!found.get(id)?.includes(position)) found.set(id, [...(found.get(id) ?? []), position]);

        return found;
    }, [tags, picked]);

    if (owners.size === 0) return null;

    return <Presence prepared={prepared} gizmo={gizmo} tags={tags} owners={owners} />;
}
