import { useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useReducedMotion } from 'motion/react';
import { Matrix4, type Mesh, type Object3D, Raycaster, Vector3 } from 'three';

import { nearestSpot, moveAt, useStress, useStressHover } from '@/entities/stress';
import { placeCallouts, type Box } from '@/entities/team';

import { outlineGlyph, projectPoint, stage, viewOf, type Stage, type View } from '../../lib/stress/stage';
import { hideProbe, PEAK, tags, type Tag } from '../../lib/stress/tags';

/** Seconds between new places for the tags, between looks at the tools over the canvas, and at what hides the peak. */
const PLACE_EVERY = 0.08,
    LOOK_EVERY = 0.3,
    PEEK_EVERY = 0.12;

/** Distance of a tag from the edge of the canvas, like every tool. */
const EDGE = 12;

const shift = { x: 0, y: 0, z: 0 };

const caster = new Raycaster();

function isShown(object: Object3D) {

    for (let node: Object3D | null = object; node; node = node.parent) if (!node.visible) return false;

    return true;
}

/** Where the highest stress is on the surface that is drawn, and how it moves. */
function usePeak() {

    const known = useRef<{ stage?: Stage['skin']; key: string; at: { x: number; y: number; z: number }; move: { x: number; y: number; z: number } }>({
        key: '',
        at: shift,
        move: shift,
    });

    return ({ skin, shape }: Stage) => {

        const { run } = useStress.getState();

        if (!run || !shape) return undefined;

        const { x, y, z } = run.report.figures.peakAt;

        const key = [x, y, z].join();

        if (known.current.key !== key || known.current.stage !== skin) {

            const spot = nearestSpot(skin, { x: x / 1000, y: y / 1000, z: z / 1000 });

            known.current = { stage: skin, key, at: spot?.at ?? shift, move: spot ? moveAt(skin, spot, shape.move) : shift };
        }

        return known.current;
    };
}

/** So many points of the surface are enough to tell where the part is on the screen. */
const SAMPLES = 400;

/** Box of the tested part and its signs on the screen as they are drawn, which no tag should cover. */
function boxOf({ skin, shape, glyphs }: Stage, view: View): Box {

    const box: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

    const { position } = skin;

    const step = 3 * Math.max(1, Math.ceil(position.length / 3 / SAMPLES));

    const include = ({ x, y, ahead }: { x: number; y: number; ahead: boolean }) => {

        if (!ahead) return;
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y);
    };

    for (let i = 0; i < position.length; i += step)
        include(
            projectPoint({ x: position[i]!, y: position[i + 1]!, z: position[i + 2]! }, shape ? { x: shape.move[i]!, y: shape.move[i + 1]!, z: shape.move[i + 2]! } : shift, view),
        );

    for (const glyph of glyphs) outlineGlyph(glyph, view).forEach(include);

    return box;
}

/** Keeps every tag beside the part and its line on the mark, without a render per frame. */
export function StressMotion({ gizmo }: { gizmo: 'bottom-right' | 'top-left' }) {

    const { gl, camera, size, invalidate } = useThree();

    const reduced = useReducedMotion() ?? false;

    const clock = useRef({
        place: Infinity,
        look: Infinity,
        peek: Infinity,
        moved: true,
        tools: [] as Box[],
        behind: false,
        of: undefined as object | undefined,
        bend: 0,
        view: new Matrix4(),
        eye: new Vector3(),
        way: new Vector3(),
    });

    const peakOf = usePeak();

    useFrame((_, raw) => {

        const { current } = stage;

        const time = clock.current;

        const delta = Math.min(raw, 0.05);

        camera.updateMatrixWorld();

        if (!current) return;

        current.mesh.updateWorldMatrix(true, false);

        const visible = isShown(current.mesh);

        const view = viewOf(current, camera, size);

        // The value at the pointer belongs to the picture that was under it, and in a recording the part moves as well.
        if (!time.view.equals(view.view)) {

            time.view.copy(view.view);
            time.moved = true;
            hideProbe();
        }

        const { width, height } = size;

        const peak = peakOf(current);

        const shown: { key: string; tag: Tag }[] = [];

        // The highest stress goes first and gets the best place.
        const wanted = [...tags].sort(([a], [b]) => Number(b === PEAK) - Number(a === PEAK));

        for (const [key, tag] of wanted) {

            const glyph = current.glyphs.find(({ mark }) => tag.marks.includes(mark));

            const outline = glyph && outlineGlyph(glyph, view)[0];

            const point = key === PEAK ? peak && projectPoint(peak.at, peak.move, view) : outline;

            const isIn = Boolean(visible && point?.ahead && point.x > 0 && point.y > 0 && point.x < width && point.y < height && tag.label.offsetParent);

            // A tag that has just appeared must say it as well.
            if (key === PEAK) tag.root.toggleAttribute('data-behind', time.behind);

            tag.root.style.opacity = isIn ? (key === PEAK && time.behind ? '0.62' : '1') : '0';
            tag.root.style.pointerEvents = tag.root.style.visibility = '';

            if (!isIn || !point) {

                // A hidden tag must not catch clicks either.
                tag.root.style.visibility = 'hidden';
                tag.at = undefined;
                tag.want = undefined;
                continue;
            }

            tag.point = { x: point.x, y: point.y };
            tag.free = (outline?.radius ?? 0) * 0.85;
            shown.push({ key, tag });
        }

        if (shown.length === 0) return;

        time.look += delta;
        time.place += delta;
        time.peek += delta;

        if (time.look >= LOOK_EVERY) {

            time.look = 0;

            const canvas = gl.domElement.getBoundingClientRect();

            // Every tool that floats over the canvas is made of glass (see DESIGN.md).
            time.tools = [...(gl.domElement.closest('main') ?? document).querySelectorAll('.glass')]
                .filter((element) => !element.closest('[data-stress-tags]'))
                .map((element) => element.getBoundingClientRect())
                .filter((box) => box.width > 0)
                .map((box) => ({ left: box.left - canvas.left, top: box.top - canvas.top, right: box.right - canvas.left, bottom: box.bottom - canvas.top }));

            // The axes are drawn in the canvas.
            time.tools.push(gizmo === 'top-left' ? { left: 0, top: 64, right: 104, bottom: 168 } : { left: width - 116, top: height - 116, right: width, bottom: height });
        }

        // Whether the part itself stands between the eye and its highest stress. That changes with the view, the answer and the bend.
        if (time.of !== peak || Math.abs(time.bend - current.bend) > 1e-6 * Math.max(1, Math.abs(current.bend))) time.moved = true;

        if (time.moved && time.peek >= PEEK_EVERY && peak) {

            time.peek = 0;
            time.moved = false;
            time.of = peak;
            time.bend = current.bend;

            const surface = current.mesh.children.find((child) => child.renderOrder === 1) as Mesh | undefined;

            time.eye.setFromMatrixPosition(camera.matrixWorld);
            time.way
                .set(peak.at.x + peak.move.x * current.bend, peak.at.y + peak.move.y * current.bend, peak.at.z + peak.move.z * current.bend)
                .applyMatrix4(current.mesh.matrixWorld)
                .sub(time.eye);

            const distance = time.way.length();

            caster.set(time.eye, time.way.normalize());

            const [hit] = surface ? caster.intersectObject(surface, false) : [];

            time.behind = Boolean(hit && hit.distance < distance - current.radius * view.scale * 0.02);
        }

        const hovered = useStressHover.getState().mark;

        const held = shown.find(({ tag }) => hovered !== null && tag.marks.includes(hovered));

        if (time.place >= PLACE_EVERY || shown.some(({ tag }) => !tag.at)) {

            time.place = 0;

            for (const { tag } of shown) {

                // A tag under the pointer opens to show its name. It keeps its place, or it would run away.
                if (tag !== held?.tag || !tag.want) tag.size = { width: tag.label.offsetWidth, height: tag.label.offsetHeight };
            }

            const places = placeCallouts(
                shown.map(({ key, tag }) => ({ key, ...tag.point, ...tag.size, ...(tag.want ? { at: tag.want } : {}) })),
                { frame: { left: EDGE, top: EDGE, right: width - EDGE, bottom: height - EDGE }, model: boxOf(current, view), obstacles: time.tools },
            );

            for (const { key, tag } of shown) if (tag !== held?.tag || !tag.want) tag.want = places.get(key);
        }

        for (const { tag } of shown) {

            const { label, lines, dot, point, want } = tag;

            if (!want) continue;

            const pull = !tag.at || reduced ? 1 : 1 - Math.exp(-13 * delta);

            const from = tag.at ?? want;

            tag.at = { x: from.x + (want.x - from.x) * pull, y: from.y + (want.y - from.y) * pull };

            // It finishes its way even if the scene is about to rest.
            if (Math.hypot(want.x - tag.at.x, want.y - tag.at.y) > 0.5) invalidate();

            const { width: labelWidth, height: labelHeight } = tag.size;

            const { y } = tag.at;

            // Left of its mark an open tag grows to the left, and nowhere under a tool or past the edge.
            const now = tag === held?.tag ? label.offsetWidth : labelWidth;

            const { x: left } = tag.at;

            const end = time.tools.reduce(
                (right, box) => (box.top < y + labelHeight && box.bottom > y && box.left >= left + labelWidth ? Math.min(right, box.left - EDGE / 2) : right),
                width - EDGE,
            );

            const x = Math.max(EDGE, Math.min(left + labelWidth / 2 < point.x ? left + labelWidth - now : left, Math.max(end, left + labelWidth) - now));

            label.style.transform = 'translate3d(' + Math.round(x * 2) / 2 + 'px,' + Math.round(y * 2) / 2 + 'px,0)';
            tag.root.style.zIndex = tag === held?.tag ? '1' : '';

            const aside = Math.max(x - point.x, point.x - x - now);

            const apart = Math.max(y - point.y, point.y - y - labelHeight);

            // The line leaves the tag level, like a leader on a drawing, then goes to the mark.
            const level = aside > 0 && aside > apart;

            const isRight = x > point.x;

            const start = level
                ? { x: isRight ? x : x + now, y: y + labelHeight / 2 }
                : { x: Math.max(x + 10, Math.min(x + now - 10, point.x)), y: point.y > y ? y + labelHeight : y };

            const bend = { x: start.x + (level ? (isRight ? -10 : 10) : 0), y: start.y };

            const long = Math.hypot(point.x - bend.x, point.y - bend.y);

            const share = Math.max(0, 1 - tag.free / (long || 1));

            const path = ['M', start, 'L', bend, 'L', { x: bend.x + (point.x - bend.x) * share, y: bend.y + (point.y - bend.y) * share }]
                .map((step) => (typeof step === 'string' ? step : step.x.toFixed(1) + ' ' + step.y.toFixed(1)))
                .join('');

            for (const line of lines) line.setAttribute('d', path);
            dot.setAttribute('cx', String(point.x));
            dot.setAttribute('cy', String(point.y));
            dot.setAttribute('visibility', tag.free ? 'hidden' : 'visible');
        }
    });

    return null;
}
