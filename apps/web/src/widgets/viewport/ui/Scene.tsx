import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { CameraControls, CameraControlsImpl, GizmoHelper, GizmoViewport, Grid } from '@react-three/drei';
import { useReducedMotion } from 'motion/react';
import { Box3, type Group, type PerspectiveCamera, Vector3 } from 'three';

import { loadCourse, useSimulation } from '@/entities/simulation';
import { buildCourse, studioToneMapping, useAssembly } from '@/entities/assembly';
import { useEnvironment } from '@/entities/environment';
import { focusCamera, useCameraCommand, useCameraSensitivity } from '@/features/control-camera';
import { useConversation } from '@/features/send-prompt';
import { useTheme } from '@/shared/components/theme';

import { useAwake } from '../lib/awake';
import { viewSpot } from '../lib/stress/focus';
import { clickBeside, useTestedPart } from '../lib/stress/stage';
import { trackedOffset } from '../lib/tracking';

import { AgentPresence, AgentTags } from './AgentPresence';
import { Model, usePreparedModel } from './Model';
import { StressMotion, StressTags } from './stress';
import { ContactShadow, Studio } from './Studio';
import { TestEnvironment } from './TestEnvironment';

export type GizmoPlacement = 'bottom-right' | 'top-left';

// Corner offsets in px. Top-left (narrow screens) clears the 52px top bar.
const gizmoMargins: Record<GizmoPlacement, [number, number]> = {
    'bottom-right': [64, 64],
    'top-left': [52, 116],
};

// Every model is normalised to a 7-unit diagonal standing on the floor at the
// origin (prepareModel), so the camera's limits can be fixed numbers: close
// enough to read a small part, never inside one, never so far the model is a
// speck, and the orbit point never pans off the stage.
const limits = { min: 0.6, max: 40 };

const stage = new Box3(new Vector3(-9, -0.5, -9), new Vector3(9, 9, 9));

/** Pixels at each edge that the agent's bar, its conversation and the windows beside it cover. */
export interface StageInset {
    top?: number;
    right?: number;
    bottom?: number;
    left?: number;
}

// The distance that frames a whole model on a landscape canvas.
const OVERVIEW = 14;

// A course is seen from behind its start and farther away, with the way ahead in the picture.
const course = { overview: 26, ahead: 1.75, from: new Vector3(-5, 4, 10) };

// The part of the canvas's height that a model at that distance needs with room around it:
// as wide as its whole diagonal, but never as tall, because it is seen from above.
const span = { width: 0.88, height: 0.76 };

// Settling times in seconds. A release glides out in about a quarter second;
// while dragging the camera trails the pointer only slightly. Reduced motion
// moves instantly and focus or reset jump instead of flying.
const smooth = { settle: 0.22, drag: 0.06, climb: 0.2 };

const { ACTION } = CameraControlsImpl;

// A trackpad scroll reports wheelDeltaY as exactly -3 × deltaY (a wheel
// reports notches of 120), or scrolls sideways. One gesture keeps the kind
// its first event got, so a fast flick cannot flip between pan and zoom.
function trackpadScroll(event: WheelEvent) {

    const legacy = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;

    if (event.deltaX !== 0) return true;

    return legacy ? legacy === -3 * event.deltaY : event.deltaMode === 0;
}

function Controls({ prepared, inset, onCourse }: { prepared: ReturnType<typeof usePreparedModel>; inset: StageInset; onCourse: boolean }) {

    const ref = useRef<CameraControlsImpl>(null);

    const reduced = useReducedMotion() ?? false;

    const sensitivity = useCameraSensitivity();

    const panScale = useRef(sensitivity.pan);

    panScale.current = sensitivity.pan;

    const size = useThree((state) => state.size);

    const invalidate = useThree((state) => state.invalidate);

    const { top = 0, right = 0, bottom = 0, left = 0 } = inset;

    // The model is framed in the part of the canvas that nothing covers.
    const free = { width: Math.max(1, size.width - left - right), height: Math.max(1, size.height - top - bottom) };

    const fitScale = Math.min(limits.max / OVERVIEW, Math.max(1, (span.width * size.height) / free.width, (span.height * size.height) / free.height));

    // How far that part's middle is from the canvas's own, in pixels to the right and up.
    const aside = useRef({ x: 0, y: 0 });

    const element = useThree(({ gl }) => gl.domElement);

    const previousScale = useRef(fitScale);

    const previousSize = useRef(size);

    const followed = useRef(new Vector3());

    const interacted = useRef(false);

    const scratch = useMemo(() => ({ position: new Vector3(), target: new Vector3(), offset: new Vector3() }), []);

    // A tracked vehicle carries the camera with it. This runs after the model has moved (-2) and
    // before the controls place the camera (-1), so both are drawn at the same moment.
    useFrame((_, delta) => {

        const controls = ref.current;

        if (!controls) return;

        const offset = trackedOffset(prepared?.scale, scratch.offset, onCourse);

        const before = followed.current;

        // The view rises with a slope but not with every bump the wheels take. A jump in time is no bump.
        const rise = offset.y - before.y;

        if (Math.abs(rise) > 0.001 && !reduced && Math.hypot(offset.x - before.x, offset.z - before.z) < 1) offset.y = before.y + rise * (1 - Math.exp(-delta / smooth.climb));

        if (before.equals(offset)) return;

        // The stage bounds the orbit point only while the model stays home. Setting it moves a
        // point outside back to the edge, so the camera has to be home first.
        controls.setBoundary(undefined);

        // Both the point the view turns around and the one it glides to move along. Setting a new
        // view instead would end every turn, zoom and glide the user has under way.
        scratch.target.subVectors(offset, before);
        controls['_target'].add(scratch.target);
        controls['_targetEnd'].add(scratch.target);
        before.copy(offset);

        if (offset.lengthSq() === 0) controls.setBoundary(stage);
    }, -1.5);

    // Keep the user's orbit, pan and relative zoom when the canvas is resized or partly
    // covered. A cover glides in with its panel; a resize follows the window at once.
    useLayoutEffect(() => {

        const controls = ref.current;

        const resized = previousSize.current !== size;

        if (controls && fitScale !== previousScale.current) {

            const distance = controls.getPosition(scratch.position, true).distanceTo(controls.getTarget(scratch.target, true));

            void controls.dollyTo(distance * (fitScale / previousScale.current), !resized && !reduced);
        }

        previousScale.current = fitScale;
        previousSize.current = size;

        // The canvas may be at rest when a panel changes size on its own.
        invalidate();
    }, [bottom, fitScale, invalidate, left, reduced, right, scratch, size, top]);

    // Slide the picture, not the orbit point: the model turns around itself wherever it stands.
    useFrame(({ camera }, delta) => {

        const shift = aside.current;

        const x = (left - right) / 2;

        const y = (bottom - top) / 2;

        // The first model appears in its place.
        const step = reduced || !prepared ? 1 : 1 - Math.exp(-Math.min(delta, 0.05) / (smooth.settle / 2));

        shift.x = Math.abs(x - shift.x) < 0.5 ? x : shift.x + (x - shift.x) * step;
        shift.y = Math.abs(y - shift.y) < 0.5 ? y : shift.y + (y - shift.y) * step;

        const { view } = camera as PerspectiveCamera;

        const shown = view?.enabled ? view : undefined;

        if ((shown?.offsetX ?? 0) === -shift.x && (shown?.offsetY ?? 0) === shift.y && (!shown || (shown.fullWidth === size.width && shown.fullHeight === size.height))) return;

        if (shift.x === 0 && shift.y === 0) (camera as PerspectiveCamera).clearViewOffset();
        else (camera as PerspectiveCamera).setViewOffset(size.width, size.height, -shift.x, shift.y, size.width, size.height);

        invalidate();
    });

    useEffect(() => {

        const controls = ref.current;

        if (!controls) return;

        controls.smoothTime = reduced ? 0 : smooth.settle;
        controls.draggingSmoothTime = reduced ? 0 : smooth.drag;
    }, [reduced]);

    // Pointer mapping: left orbits, Shift+left or right pans, middle dollies.
    // A mouse wheel or a trackpad pinch zooms towards the cursor; a two-finger
    // trackpad scroll pans. Listening in the capture phase on the canvas's
    // container runs before the controls' own wheel handler.
    useEffect(() => {

        const controls = ref.current;

        const container = element.parentElement;

        if (!controls || !container) return;

        let gesture: { pan: boolean; until: number } | null = null;

        let pinching = false;

        // The controls aim at the cursor or at the pinching fingers from the middle of this
        // box, so it moves with the picture: that is where the orbit point is drawn.
        const box = controls['_getClientRect'];

        controls['_getClientRect'] = (target) => {

            const rect = box.call(controls, target);

            if (rect) {

                rect.x += aside.current.x;
                rect.y -= aside.current.y;
            }

            return rect;
        };

        function onPointerDown(event: PointerEvent) {

            interacted.current = true;

            if (controls) controls.mouseButtons.left = event.shiftKey ? ACTION.TRUCK : ACTION.ROTATE;
        }

        function onWheel(event: WheelEvent) {

            interacted.current = true;

            if (!controls || pinching) return;

            const now = event.timeStamp;

            if (!gesture || now > gesture.until) gesture = { pan: !event.ctrlKey && trackpadScroll(event), until: 0 };

            gesture.until = now + 140;

            if (!gesture.pan && !event.ctrlKey) return;

            event.preventDefault();
            event.stopPropagation();

            // A trackpad pinch arrives as a wheel with Ctrl. The controls would answer it with a
            // longer lens around the orbit point, so it goes on as a plain wheel at the cursor.
            if (event.ctrlKey) {

                const { deltaY, deltaMode, clientX, clientY } = event;

                pinching = true;
                element.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode, clientX, clientY, bubbles: true, cancelable: true }));
                pinching = false;

                return;
            }

            // Pixels to world units at the orbit point, so the model tracks
            // the fingers at any zoom.
            const camera = controls.camera as PerspectiveCamera;

            const perPixel = (2 * controls.distance * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, element.clientHeight);

            void controls.truck(event.deltaX * perPixel * panScale.current, event.deltaY * perPixel * panScale.current, !reduced);
        }

        container.addEventListener('pointerdown', onPointerDown, { capture: true });
        container.addEventListener('wheel', onWheel, { capture: true, passive: false });

        return () => {

            controls['_getClientRect'] = box;
            container.removeEventListener('pointerdown', onPointerDown, { capture: true });
            container.removeEventListener('wheel', onWheel, { capture: true });
        };
    }, [element, reduced]);

    // Keyboard, Blender style. W A S D walk over the floor, Q E sink and rise,
    // Shift moves faster; the speed ramps in and out so a tap nudges and a hold
    // glides. 1, 3 and 7 (number row or numpad) look from the front, right and
    // top, Ctrl the opposite side; F or period focuses the selection and Home
    // frames the model. Typing in a field or a menu never moves the camera.
    const held = useRef(new Set<string>());

    const velocity = useRef(new Vector3());

    useEffect(() => {

        const keys = held.current;

        function typing(target: EventTarget | null) {

            return (
                target instanceof HTMLElement &&
                (target.isContentEditable || Boolean(target.closest('input,textarea,select,[role="textbox"],[role="menu"],[role="listbox"],[role="dialog"]')))
            );
        }

        function view(direction: Vector3) {

            const controls = ref.current;

            if (!controls) return;

            controls.getTarget(scratch.target, true);

            const eye = direction.setLength(controls.distance).add(scratch.target);

            void controls.setLookAt(eye.x, eye.y, eye.z, scratch.target.x, scratch.target.y, scratch.target.z, !reduced);
        }

        function onKeyDown(event: KeyboardEvent) {

            if (event.key === 'Shift') keys.add('Shift');

            if (event.metaKey || event.altKey || event.isComposing || typing(event.target)) return;

            const code = event.code;

            const flip = event.ctrlKey ? -1 : 1;

            const views: Record<string, Vector3> = {
                Digit1: new Vector3(0, 0, flip),
                Numpad1: new Vector3(0, 0, flip),
                Digit3: new Vector3(flip, 0, 0),
                Numpad3: new Vector3(flip, 0, 0),
                // A hair off the pole, so the orbit keeps a heading.
                Digit7: new Vector3(0, flip, 0.0001),
                Numpad7: new Vector3(0, flip, 0.0001),
            };

            if (views[code]) {

                event.preventDefault();
                interacted.current = true;
                view(views[code]);

                return;
            }

            if (event.ctrlKey) return;

            if (code === 'KeyF' || code === 'Period' || code === 'NumpadDecimal') {

                event.preventDefault();
                focusCamera(useAssembly.getState().selected);

                return;
            }

            if (code === 'Home') {

                event.preventDefault();
                focusCamera(null);

                return;
            }

            if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(code)) {

                event.preventDefault();
                interacted.current = true;
                keys.add(code);
            }
        }

        function onKeyUp(event: KeyboardEvent) {

            keys.delete(event.key === 'Shift' ? 'Shift' : event.code);
        }

        function release() {

            keys.clear();
        }

        window.addEventListener('keydown', onKeyDown, { capture: true });
        window.addEventListener('keyup', onKeyUp, { capture: true });
        window.addEventListener('blur', release);

        return () => {

            window.removeEventListener('keydown', onKeyDown, { capture: true });
            window.removeEventListener('keyup', onKeyUp, { capture: true });
            window.removeEventListener('blur', release);
            keys.clear();
        };
    }, [reduced, scratch]);

    useFrame((_, delta) => {

        const controls = ref.current;

        const keys = held.current;

        if (!controls || (![...keys].some((key) => key !== 'Shift') && velocity.current.lengthSq() < 1e-8)) return;

        const axis = (plus: string, minus: string) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);

        // World units per second, proportional to how far the camera is, so a
        // close look creeps and an overview travels.
        const speed = Math.max(0.6, controls.distance) * 0.9 * panScale.current * (keys.has('Shift') ? 2.5 : 1);

        const wanted = new Vector3(axis('KeyD', 'KeyA'), axis('KeyE', 'KeyQ'), axis('KeyW', 'KeyS')).multiplyScalar(speed);

        const step = Math.min(delta, 0.05);

        velocity.current.lerp(wanted, reduced ? 1 : 1 - Math.exp(-14 * step));

        if (velocity.current.lengthSq() < 1e-8) {

            velocity.current.set(0, 0, 0);

            return;
        }

        void controls.truck(velocity.current.x * step, 0, false);
        void controls.forward(velocity.current.z * step, false);
        void controls.elevate(velocity.current.y * step, false);
    });

    // Focus a part, or frame the whole model, with a glide on the slow tier.
    useLayoutEffect(() => {

        function frame({ target, at }: ReturnType<typeof useCameraCommand.getState>, animate: boolean) {

            const controls = ref.current;

            if (!controls) return;

            const focused = prepared?.parts.find((part) => part.id === target);

            // A spot on a part is seen from its own side and from close by.
            if (at && prepared && focused) return void controls.setLookAt(...viewSpot(focused, at, prepared, controls.camera, limits.min), animate && !reduced);

            const sphere = focused?.sphere;

            const look = (sphere?.center ?? prepared?.center ?? new Vector3()).clone().add(followed.current);

            const way = onCourse && !sphere;

            if (way) look.x += course.ahead;

            const distance = previousScale.current * (sphere ? Math.max(0.5, sphere.radius * 4) : way ? course.overview : OVERVIEW);

            const eye = (way ? course.from.clone() : new Vector3(4, 7, 10)).setLength(Math.min(limits.max, distance)).add(look);

            void controls.setLookAt(eye.x, eye.y, eye.z, look.x, look.y, look.z, animate && !reduced);
        }

        // Fit when the first model or its course arrives, unless the user already moved the camera.
        if (!interacted.current) frame({ target: null }, false);

        return useCameraCommand.subscribe((command) => {

            interacted.current = true;
            frame(command, true);
        });
    }, [onCourse, prepared, reduced]);

    return (
        <CameraControls
            ref={ref}
            makeDefault
            onStart={() => {

                interacted.current = true;
            }}
            minDistance={limits.min}
            maxDistance={limits.max}
            dollyToCursor
            dollySpeed={0.3 * sensitivity.zoom}
            truckSpeed={2 * sensitivity.pan}
            azimuthRotateSpeed={sensitivity.orbit}
            polarRotateSpeed={sensitivity.orbit}
            smoothTime={reduced ? 0 : smooth.settle}
            draggingSmoothTime={reduced ? 0 : smooth.drag}
            boundaryFriction={0.2}
            mouseButtons={{ left: ACTION.ROTATE, middle: ACTION.DOLLY, right: ACTION.TRUCK, wheel: ACTION.DOLLY }}
            touches={{ one: ACTION.TOUCH_ROTATE, two: ACTION.TOUCH_DOLLY_TRUCK, three: ACTION.TOUCH_TRUCK }}
        />
    );
}

/**
 * Changes whenever the experiment's environment may have changed: a run starts
 * or settles, an iteration lands, or the agent's set_environment call completes.
 */
function useEnvironmentVersion() {

    return useConversation((state) => {

        const set = state.turns.reduce((count, turn) => count + turn.tools.filter((step) => step.tool.endsWith('set_environment') && step.status === 'complete').length, 0);

        return [state.phase === 'submitted' || state.phase === 'streaming' ? 'live' : 'idle', state.seenIterations, set].join(':');
    });
}

// The renderer reads these once, so they must not change between renders.
const renderer = { toneMapping: studioToneMapping() };

/** Phones get lighter surfaces, smaller shadows and fewer pixels. */
const simple = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse) and (max-width: 1023px)').matches;

export default function Scene({ experimentId, grid, gizmo, inset }: { experimentId?: string; grid: boolean; gizmo: GizmoPlacement; inset: StageInset }) {

    const prepared = usePreparedModel();

    // Read outside the Canvas: the query client lives in the DOM tree.
    const version = useEnvironmentVersion();

    const { data: environment } = useEnvironment(experimentId, version);

    const { dark } = useTheme();

    const start = prepared?.parts.find((part) => part.id === 'chassis')?.transform.position.x;

    const checks = useConversation((state) => state.progress.checks);

    // A rover's test course is drawn as a marked track with its finish line, which moves when the user changes the distance.
    const { data: frozen } = useQuery({
        queryKey: ['course', experimentId, version, checks],
        queryFn: ({ signal }) => (experimentId ? loadCourse(experimentId, signal) : null),
        enabled: Boolean(start !== undefined && environment?.objects.some((object) => object.id === 'platform')),
        placeholderData: (previous, query) => (query?.queryKey[1] === experimentId ? previous : undefined),
        staleTime: Infinity,
        retry: 1,
    });

    const track = useMemo(() => (frozen && start !== undefined ? buildCourse(frozen, start, dark) : null), [dark, frozen, start]);

    useEffect(() => () => track?.dispose(), [track]);

    // Where the ground under the start of the course is, below the raised track.
    const ground = useMemo(() => (track && prepared ? prepared.offset.y + new Box3().setFromObject(track.group).min.y * prepared.scale - 0.03 : 0), [prepared, track]);

    // A floor's top sits on the model's base (y = 0); lift the grid and shadows just above it.
    const floor = Boolean(prepared && environment?.objects.length);

    const moving = useSimulation((state) => Boolean(state.result || state.live));

    const sketching = useAssembly((state) => Boolean(state.model && 'sketch' in state.model));

    const hidden = useAssembly((state) => state.hidden);

    const awake = useAwake();

    const tested = useTestedPart();

    const parts = useRef<Group>(null);

    // Phones skip the contact shadow while parts move: it is drawn anew for every frame.
    const grounded = !(simple && moving) && !sketching;

    return (
        <>
            <Canvas
                shadows="percentage"
                resize={{ debounce: 0 }}
                dpr={simple ? [1, 1.5] : [1, 2]}
                gl={renderer}
                frameloop={awake ? 'always' : 'demand'}
                camera={{ position: [4, 9, 10], fov: 36 }}
                onPointerMissed={() => clickBeside() || useAssembly.getState().select(null)}
                fallback={<p>WebGL is unavailable. Enable hardware acceleration and reload.</p>}
            >
                <Controls prepared={prepared} inset={inset} onCourse={Boolean(track)} />
                <Studio dark={dark} simple={simple} scale={prepared?.scale} />
                {prepared && (
                    <>
                        <Model prepared={prepared} group={parts} simple={simple}>
                            {track ? <primitive object={track.group} /> : environment?.objects.length ? <TestEnvironment environment={environment} dark={dark} /> : null}
                        </Model>
                        <AgentPresence prepared={prepared} gizmo={gizmo} />
                        {tested !== null && <StressMotion gizmo={gizmo} />}
                        {grounded && (
                            <ContactShadow
                                model={parts}
                                version={prepared.parts.map(({ geometry }) => geometry.uuid).join() + hidden.join() + (tested ?? '')}
                                moving={moving}
                                height={floor ? 0.006 : -0.01}
                                dark={dark}
                                simple={simple}
                                scale={prepared.scale}
                            />
                        )}
                    </>
                )}
                {grid && (
                    <Grid
                        position-y={track ? ground : floor ? 0.012 : -0.03}
                        followCamera
                        infiniteGrid
                        cellSize={0.5}
                        sectionSize={2.5}
                        fadeDistance={32}
                        cellColor={dark ? '#353941' : '#bfc4ce'}
                        sectionColor={dark ? '#555b65' : '#959ca8'}
                        sectionThickness={1}
                    />
                )}
                <GizmoHelper alignment={gizmo} margin={gizmoMargins[gizmo]}>
                    {/* Labels sit on the light axis discs, so dark ink reads in both themes:
                        the light theme's foreground, or the dark theme's stage. */}
                    <GizmoViewport
                        scale={30}
                        axisColors={['#ee7579', '#79cb9b', '#6b97ff']}
                        labelColor={dark ? '#0b0c0e' : '#18191b'}
                        font="600 18px 'Mona Sans', ui-sans-serif, system-ui, sans-serif"
                    />
                </GizmoHelper>
            </Canvas>
            <AgentTags />
            <StressTags />
        </>
    );
}
