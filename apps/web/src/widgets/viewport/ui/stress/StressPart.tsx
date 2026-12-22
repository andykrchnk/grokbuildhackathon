import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useReducedMotion } from 'motion/react';
import { Color, type LineBasicMaterial, type Mesh, type Object3D, SRGBColorSpace, Vector2, Vector3 } from 'three';

import { showSafety } from '@repo/types';
import type { PreparedPart } from '@/entities/assembly';
import {
    exaggerationAt,
    findFaces,
    hoverMark,
    isOutdated,
    marksOf,
    mixAt,
    outlineFaces,
    samePicture,
    show,
    unpackField,
    useStress,
    useStressHover,
    type Skin,
    type StressShape,
} from '@/entities/stress';

import { createGlyphs } from '../../lib/stress/glyphs';
import { createBand, createHeat, createTint, OVERLAY } from '../../lib/stress/heat';
import { screenColor, useShades } from '../../lib/stress/look';
import { GHOST, ghostOn, placeMarks, readFaces, type Glyph } from '../../lib/stress/marks';
import { pictureOf } from '../../lib/stress/picture';
import { capOf, markAt, stage, type Stage } from '../../lib/stress/stage';
import { hideProbe, probe } from '../../lib/stress/tags';

/** Seconds: a new answer grows in, one swing there and back, one run of the band along the part. */
const GROW = 0.6,
    SWING = 2.4,
    SWEEP = 1.9;

/** Share of the way that something eases towards its goal in one frame. */
const pull = (delta: number, speed: number) => 1 - Math.exp(-speed * delta);

const easeOut = (share: number) => 1 - (1 - share) ** 3;

const scratch = { size: new Vector3(), place: new Vector3() };

/** Triangles of some faces and the lines around them. */
const coverOf = (skin: Skin, faces: readonly number[]) =>
    [
        () => {

            const triangles: number[] = [];

            for (let t = 0; t < skin.faces.length; t++) if (faces.includes(skin.faces[t]!)) for (let k = 0; k < 3; k++) triangles.push(skin.triangles[t * 3 + k]!);

            return Uint32Array.from(triangles);
        },
        () => outlineFaces(skin, faces),
    ] as const;

/** The answer on screen, unpacked once. A new verdict on the same calculation keeps the picture. */
function useShape(part: PreparedPart): StressShape | null {

    const field = useStress(({ run }) => pictureOf(run, part));

    const last = useRef<{ field: typeof field; shape: StressShape | null }>({ field: null, shape: null });

    return useMemo(() => {

        const { current: before } = last;

        const isSame = before.field && field && samePicture(before.field, field);

        if (!isSame) last.current = { field, shape: field && unpackField(field) };

        return last.current.shape;
    }, [field]);
}

interface StressPartProps {
    part: PreparedPart;
    /** The outline of the part as it stands without a load; it stays faintly visible while the part bends. */
    outline: LineBasicMaterial;
}

/**
 * Everything the stress test draws on its part. It lives inside the part's own mesh, so it
 * follows the part through a recording and moves with the fit of the model.
 */
export function StressPart({ part, outline }: StressPartProps) {

    const { gl, camera, size, invalidate, raycaster } = useThree();

    const reduced = useReducedMotion() ?? false;

    const shades = useShades();

    const anchor = useRef<Object3D>(null);

    const shape = useShape(part);

    const draft = useStress((state) => state.draft)!;

    const run = useStress((state) => state.run);

    const units = useStress((state) => state.units);

    const placing = useStress((state) => state.placing);

    const picked = useStress((state) => state.picked);

    const hovered = useStressHover((state) => state.mark);

    // The surface that marks stand on: the calculated one, or the part itself before that.
    const skin = useMemo((): Skin => {

        if (shape) return { position: shape.position, triangles: shape.triangles, faces: shape.faces };

        const { position } = part.geometry.attributes;

        const triangles = part.geometry.getIndex()!.array;

        return { position: position!.array, triangles, faces: findFaces(position!.count, triangles) };
    }, [shape, part.geometry]);

    const read = useMemo(() => readFaces({ skin, move: shape?.move }), [skin, shape]);

    const heat = useMemo(() => (shape ? createHeat(shape) : null), [shape]);

    useEffect(() => () => heat?.dispose(), [heat]);

    const extras = useMemo(() => {

        const geometry = heat?.surface.geometry ?? part.geometry;

        const bend = heat?.bend ?? [0];

        return { band: createBand(geometry, bend), face: createTint(geometry, bend), mark: createTint(geometry, bend) };
    }, [heat, part.geometry]);

    useEffect(
        () => () => {

            for (const extra of Object.values(extras)) extra.dispose();
        },
        [extras],
    );

    const signs = useMemo(() => createGlyphs(), []);

    useEffect(() => () => signs.dispose(), [signs]);

    // The setup without its rules and its name: only what is drawn.
    const placed = useMemo(() => placeMarks(marksOf(draft, run, units), { skin, move: shape?.move }, read, draft), [draft, run, units, skin, shape, read]);

    // What moves from frame to frame, kept out of React.
    const motion = useRef({
        shown: 0,
        level: 0,
        fade: 0,
        mode: 0,
        top: 0,
        phase: 0,
        swinging: false,
        band: 0,
        sweep: 0,
        mark: 0,
        tint: 0,
        face: 0,
        seen: null as StressShape | null,
        written: '',
    });

    const ghost = useRef<{ glyph: Glyph | null; face: number | null }>({ glyph: null, face: null });

    const emphasis = useRef(new Map<string, number>());

    const lines = useRef<readonly Glyph[]>([]);

    const current = useMemo(
        (): Omit<Stage, 'mesh'> => ({
            skin,
            ...(shape && { shape }),
            bend: 0,
            stretch: 1,
            radius: part.geometry.boundingSphere?.radius ?? 0.01,
            glyphs: placed.glyphs,
            probe: (spot, at) => {

                const { run: answer, color, times, units: system, isRunning } = useStress.getState();

                if (!spot || !at || !shape || !answer || isRunning || !probe.root || !probe.value || !probe.name) return hideProbe();

                const { strength, peakMPa } = answer.report.figures;

                const stress = Math.min(peakMPa, mixAt(skin, spot, shape.stress)) * times;

                probe.value.textContent =
                    color === 'deflection'
                        ? show('length', mixAt(skin, spot, shape.deflection) * times, system)
                        : show('stress', stress, system) + ' · ' + showSafety(strength.limitMPa / stress) + '×';
                probe.name.textContent = shape.names[skin.faces[spot.triangle]] ?? '';
                probe.root.style.opacity = '1';
                probe.root.style.transform = 'translate3d(' + Math.round(at.x) + 'px,' + Math.round(at.y) + 'px,0)';
                probe.root.dataset.side = at.x > size.width - 220 ? 'left' : 'right';
            },
            follow: (spot) => {

                const { placing: type } = useStress.getState();

                ghost.current = spot && type ? { glyph: ghostOn(type, spot, read, { skin, move: shape?.move }), face: skin.faces[spot.triangle]! } : { glyph: null, face: null };
                motion.current.written = '';
                invalidate();
            },
        }),
        [skin, shape, part.geometry, placed, size.width, read, invalidate],
    );

    useLayoutEffect(() => {

        // The part's own mesh is the parent of all this.
        const mesh = anchor.current?.parent as Mesh | null;

        if (!mesh) return;

        const next: Stage = { ...current, mesh, bend: stage.current?.bend ?? 0, stretch: stage.current?.stretch ?? 1 };

        stage.current = next;
        motion.current.written = '';
        invalidate();

        return () => {

            if (stage.current === next) stage.current = null;
        };
    }, [current, invalidate]);

    // Hovering finds a mark by its line on the screen: signs are too thin to hit with a ray.
    useEffect(() => {

        const canvas = gl.domElement;

        const find = ({ offsetX, offsetY }: PointerEvent, near: number) => markAt(offsetX, offsetY, camera, size, near);

        let timer: number | undefined;

        const onMove = (event: PointerEvent) => {

            if (event.pointerType !== 'mouse') return;
            hoverMark(event.buttons || useStress.getState().placing ? null : find(event, 7));
        };

        const onLeave = ({ pointerType }: PointerEvent) => {

            // A finger that lifts leaves before its click arrives, and the click needs the mark.
            if (pointerType === 'mouse') hoverMark(null);
            stage.current?.follow(null);
            hideProbe();
        };

        // A finger does not hover, so it finds the mark when it comes down.
        const onDown = (event: PointerEvent) => {

            hideProbe();

            if (event.pointerType === 'mouse' || useStress.getState().placing) return;
            window.clearTimeout(timer);
            hoverMark(find(event, 18));
            timer = window.setTimeout(() => hoverMark(null), 600);
        };

        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerleave', onLeave);
        canvas.addEventListener('pointerdown', onDown);

        return () => {

            window.clearTimeout(timer);
            hoverMark(null);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerleave', onLeave);
            canvas.removeEventListener('pointerdown', onDown);
        };
    }, [gl, camera, size]);

    useEffect(() => {

        const { style } = gl.domElement;

        style.cursor = placing ? 'crosshair' : hovered ? 'pointer' : '';

        return () => {

            style.cursor = '';
        };
    }, [gl, placing, hovered]);

    // Escape ends the placing and nothing else, so it stops here before any panel hears it.
    useEffect(() => {

        if (!placing) return;

        hideProbe();

        const onKeyDown = (event: KeyboardEvent) => {

            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            useStress.getState().set({ placing: null });
        };

        window.addEventListener('keydown', onKeyDown, { capture: true });

        return () => {

            window.removeEventListener('keydown', onKeyDown, { capture: true });
            stage.current?.follow(null);
        };
    }, [placing]);

    // The parts that step back are on the layer of the overlays, and still take clicks.
    useLayoutEffect(() => {

        camera.layers.enable(OVERLAY);
        raycaster.layers.enable(OVERLAY);

        return () => {

            camera.layers.disable(OVERLAY);
            raycaster.layers.disable(OVERLAY);
        };
    }, [camera, raycaster]);

    useLayoutEffect(() => {

        const plain = new Color(part.look.color).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);

        heat?.uniforms.uPlain.value.set(plain.r, plain.g, plain.b);
        signs.uniforms.uLoad.value.set(...screenColor(shades.load));
        signs.uniforms.uHold.value.set(...screenColor(shades.hold));
        signs.uniforms.uHalo.value.set(...screenColor(shades.halo));
        signs.uniforms.uAccent.value.set(...screenColor(shades.accent));

        extras.band.uniforms.uColor.value.set(...screenColor(shades.accent));

        // Blue lights up a plain part, but half of the coloured one is blue already.
        const light = heat ? '#ffffff' : shades.accent;

        for (const { uniforms, border } of [extras.face, extras.mark]) {

            uniforms.uColor.value.set(...screenColor(light));
            border.material.color.set(light);
        }

        invalidate();
    }, [part.look.color, heat, extras, signs, shades, invalidate]);

    const buffer = useMemo(() => new Vector2(), []);

    useFrame((_, raw) => {

        const here = stage.current;

        if (!here) return;

        // After a rest the clock has run on; nothing should jump because of it.
        const delta = Math.min(raw, 0.05);

        const { times, color, isBending, isSwinging, isRunning, run: answer, draft: setup, picked: chosen } = useStress.getState();

        const state = motion.current;

        const figures = answer?.report.figures;

        const scale = here.mesh.getWorldScale(scratch.size).x;

        const distance = Math.max(0.1, camera.position.distanceTo(here.mesh.getWorldPosition(scratch.place)));

        const pixels = (here.radius * scale * camera.projectionMatrix.elements[5]! * size.height) / distance;

        // A new answer starts from the plain part.
        if (state.seen !== shape) {

            state.seen = shape;
            state.shown = reduced ? 1 : 0;
            state.fade = 0;
        }

        if (heat && shape && answer && figures) {

            state.shown = Math.min(1, state.shown + delta / GROW);

            const { uniforms, bend, edges } = heat;

            const grown = easeOut(state.shown);

            const step = reduced ? 1 : pull(delta, 14);

            const top = Math.max(color === 'safety' ? figures.strength.limitMPa : figures.peakMPa, 1e-30);

            // The scale glides from one end to the other, in steps of the same factor.
            state.top = state.top && state.shown > 0.05 && state.mode < 0.5 ? state.top * (top / state.top) ** step : top;
            state.mode += ((color === 'deflection' ? 1 : 0) - state.mode) * step;
            // What is about to be replaced steps back too, so the band of light has something to run on.
            state.fade += ((isRunning || isOutdated({ draft: setup, run: answer }) ? 1 : 0) - state.fade) * step;

            uniforms.uPeak.value = Math.max(figures.peakMPa, 1e-30);
            uniforms.uTimes.value = times;
            uniforms.uTop.value = state.top;
            uniforms.uMode.value = state.mode < 0.002 ? 0 : state.mode > 0.998 ? 1 : state.mode;
            uniforms.uLimit.value = figures.strength.limitMPa;
            uniforms.uShown.value = grown;
            uniforms.uFade.value = state.fade;
            uniforms.uRatio.value = gl.getPixelRatio();
            uniforms.uView.value.copy(gl.getDrawingBufferSize(buffer));

            const swings = isSwinging && !reduced;

            if (swings) {

                // It starts from the bend it has, wherever that is.
                if (!state.swinging) state.phase = Math.acos(1 - 2 * Math.min(1, Math.max(0, state.level))) / (2 * Math.PI);
                state.phase += delta / SWING;
                state.level = 0.5 - 0.5 * Math.cos(state.phase * 2 * Math.PI);
            } else state.level += ((isBending || isSwinging ? 1 : 0) - state.level) * (reduced ? 1 : pull(delta, 9));

            state.swinging = swings;

            if (Math.abs(state.level - (isBending ? 1 : 0)) < 0.0005 && !swings) state.level = isBending ? 1 : 0;

            // The scene rests by the clock. In a window that was hidden meanwhile, this would stay half done.
            if (state.shown < 1 || (!swings && state.level !== (isBending || isSwinging ? 1 : 0))) invalidate();

            bend[0] = exaggerationAt(answer.field, times) * times * state.level * grown;
            here.bend = bend[0]!;

            // Fine edges on a small picture would turn it black.
            edges.material.opacity = 0.62 * Math.min(1, Math.max(0.12, (pixels - 40) / 260)) * (1 - 0.4 * state.fade);

            // The straight part shows once the bent one has left it by a few pixels.
            const apart = ((here.bend * shape.reachMm) / 1000 / here.radius) * pixels;

            outline.opacity = 0.42 * Math.min(1, Math.max(0, (apart - 2) / 10));
        } else here.bend = 0;

        here.stretch = times > 0 ? Math.min(1.25, Math.max(0.75, 1 + 0.12 * Math.log10(times))) : 0.75;

        const { band, face, mark } = extras;

        state.band += ((isRunning ? 1 : 0) - state.band) * pull(delta, 8);
        state.sweep = isRunning ? state.sweep + delta / SWEEP : state.band < 0.02 ? 0 : state.sweep;
        band.mesh.visible = state.band > 0.01;
        band.uniforms.uAlpha.value = state.band;
        band.uniforms.uStill.value = reduced ? 1 : 0;
        band.uniforms.uAt.value = (state.sweep % 1) * 1.6 - 0.15;

        const lit = useStressHover.getState().mark ?? chosen;

        const faces = lit ? here.glyphs.length && placed.faces.get(lit) : undefined;

        if (faces) mark.cover(faces.join(), ...coverOf(skin, faces));
        state.mark += ((faces ? 1 : 0) - state.mark) * (reduced ? 1 : pull(delta, 16));
        mark.area.visible = mark.border.visible = state.mark > 0.01;
        // A picked mark stays picked for long, so its face keeps the colours of the answer.
        state.tint += ((!faces ? 0 : useStressHover.getState().mark ? 0.22 : 0.05) - state.tint) * (reduced ? 1 : pull(delta, 16));
        mark.uniforms.uAlpha.value = state.tint;
        mark.border.material.opacity = state.mark;

        const { face: under, glyph } = ghost.current;

        if (under !== null) face.cover(String(under), ...coverOf(skin, [under]));
        state.face += ((under !== null ? 1 : 0) - state.face) * (reduced ? 1 : pull(delta, 18));
        face.area.visible = face.border.visible = state.face > 0.01;
        face.uniforms.uAlpha.value = 0.3 * state.face;
        face.border.material.opacity = state.face;

        signs.uniforms.uHeight.value = size.height;
        signs.uniforms.uScale.value = scale;
        signs.uniforms.uCap.value = capOf(here.radius * scale);
        signs.uniforms.uBend.value = here.bend;
        signs.uniforms.uStretch.value = here.stretch;

        // Signs change only when a mark does, or while one swells under the pointer.
        const hover = useStressHover.getState().mark;

        const wanted = (id: string) => (id === chosen ? 2 : id === hover ? 1 : 0);

        let key = '';

        for (const { mark: id } of here.glyphs) {

            const goal = wanted(id);

            const now = emphasis.current.get(id) ?? 0;

            const next = goal === 2 || Math.abs(goal - now) < 0.02 || reduced ? goal : now > 1.5 ? 1 : now + (goal - now) * pull(delta, 22);

            emphasis.current.set(id, next);
            key += next.toFixed(2);
        }

        if (glyph) key += JSON.stringify([glyph.at, glyph.way]);

        if (key === state.written && lines.current === here.glyphs) return;
        state.written = key;
        lines.current = here.glyphs;
        signs.write(glyph ? [...here.glyphs, glyph] : here.glyphs, ({ mark: id }) => (id === GHOST ? 0 : (emphasis.current.get(id) ?? 0)));
    });

    // The picked mark is read inside the frame loop; a resting canvas needs a push to draw it.
    useEffect(() => invalidate(), [picked, hovered, invalidate]);

    return (
        <>
            <object3D ref={anchor} />
            {heat && (
                <>
                    <primitive object={heat.surface} dispose={null} />
                    <primitive object={heat.edges} dispose={null} />
                </>
            )}
            <primitive object={extras.band.mesh} dispose={null} />
            {[extras.face, extras.mark].flatMap(({ area, border }) => [area, border].map((object) => <primitive key={object.uuid} object={object} dispose={null} />))}
            {signs.meshes.map((mesh) => (
                <primitive key={mesh.uuid} object={mesh} dispose={null} />
            ))}
        </>
    );
}
