import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, GizmoHelper, GizmoViewport, Grid, Lightformer, OrbitControls } from '@react-three/drei';
import { Box3, Vector3 } from 'three';

import type { Environment as TrialEnvironment } from '@repo/types';
import { loadCourse, useSimulation } from '@/entities/simulation';
import { buildCourse, useAssembly } from '@/entities/assembly';
import { useCameraCommand } from '@/features/control-camera';
import { useTheme } from '@/shared/components/theme';

import { Model, usePreparedModel } from './Model';

export type GizmoPlacement = 'bottom-right' | 'top-left';

// Corner offsets in px. Top-left (narrow screens) clears the 52px top bar.
const gizmoMargins: Record<GizmoPlacement, [number, number]> = {
    'bottom-right': [64, 64],
    'top-left': [52, 116],
};

function Controls({ prepared, course }: { course: boolean; prepared: ReturnType<typeof usePreparedModel> }) {

    const ref = useRef<ComponentRef<typeof OrbitControls>>(null);

    const aspectScale = useThree(({ size }) => Math.max(1, size.height / Math.max(1, size.width)));

    const previousScale = useRef(aspectScale);

    const followed = useRef(new Vector3());

    useFrame(() => {

        const controls = ref.current;

        if (!controls) return;

        const { result, time, live } = useSimulation.getState();

        const origin = live
            ? prepared?.parts.find((p) => p.id === 'chassis')?.transform.position
            : result?.config.trackPartId === 'chassis'
              ? result.frames[0].transforms.chassis?.position
              : undefined;

        const index = result ? time / result.config.timeStep : 0;

        const position = live?.transforms.chassis?.position ?? result?.frames[Math.floor(index)]?.transforms.chassis?.position;

        const next = live ? position : (result?.frames[Math.ceil(index)]?.transforms.chassis?.position ?? position);

        function displacement(axis: 'x' | 'y' | 'z') {

            if (!prepared || !origin || !position || !next) return 0;

            return (position[axis] + (index % 1) * (next[axis] - position[axis]) - origin[axis]) * prepared.scale;
        }

        const x = displacement('x'),
            y = course ? displacement('y') : 0,
            z = displacement('z');

        if (x === followed.current.x && y === followed.current.y && z === followed.current.z) return;
        controls.object.position.sub(followed.current);
        controls.target.sub(followed.current);
        followed.current.set(x, y, z);
        controls.object.position.add(followed.current);
        controls.target.add(followed.current);
        controls.update();
    });

    const framed = useRef(false);

    const hadCourse = useRef(false);

    const interacted = useRef(false);

    // Keep the user's orbit, pan and relative zoom when panels resize the canvas.
    useLayoutEffect(() => {

        const controls = ref.current;

        if (controls) {

            controls.object.position
                .sub(controls.target)
                .multiplyScalar(aspectScale / previousScale.current)
                .add(controls.target);
            controls.update();
        }

        previousScale.current = aspectScale;
    }, [aspectScale]);

    useLayoutEffect(() => {

        function frame({ target }: ReturnType<typeof useCameraCommand.getState>) {

            const controls = ref.current;

            if (!controls) return;

            const sphere = prepared?.parts.find((part) => part.id === target)?.sphere;

            controls.target.copy(sphere?.center ?? prepared?.center ?? new Vector3()).add(followed.current);

            const distance = previousScale.current * (sphere ? Math.max(0.5, sphere.radius * 4) : course ? 26 : 14);

            if (course && !sphere) controls.target.x += 1.75;
            controls.object.position.copy((course ? new Vector3(-5, 4, 10) : new Vector3(4, 7, 10)).setLength(distance).add(controls.target));
            controls.update();
        }

        // Fit once when the first model arrives, unless the user already moved the camera.
        if (!interacted.current && (!framed.current || hadCourse.current !== course)) frame({ target: null });

        framed.current = Boolean(prepared);
        hadCourse.current = course;

        return useCameraCommand.subscribe((command) => {

            interacted.current = true;
            frame(command);
        });
    }, [prepared, course]);

    return (
        <OrbitControls
            onStart={() => {

                interacted.current = true;
            }}
            ref={ref}
            makeDefault
            minDistance={0.25}
            maxDistance={200}
        />
    );
}

export default function Scene({ grid, gizmo, experimentId, fixtures }: { fixtures?: TrialEnvironment['objects']; experimentId?: string; grid: boolean; gizmo: GizmoPlacement }) {

    const prepared = usePreparedModel();

    const { dark } = useTheme();

    const chassis = prepared?.parts.find((p) => p.id === 'chassis');

    const { data: course } = useQuery({
        queryKey: ['course', experimentId],
        enabled: Boolean(experimentId && chassis),
        queryFn: ({ signal }) => (experimentId ? loadCourse(experimentId, signal) : null),
        staleTime: Infinity,
        retry: 1,
    });

    const origin = chassis?.transform.position.x;

    const track = useMemo(() => (course && origin !== undefined ? buildCourse(course, origin, dark) : null), [course, origin, dark]);

    const floor = useMemo(() => (track ? new Box3().setFromObject(track.group).min.y : 0), [track]);

    useEffect(() => () => track?.dispose(), [track]);

    const moving = useSimulation((state) => Boolean(state.result || state.live));

    const sketching = useAssembly((state) => Boolean(state.model && 'sketch' in state.model));

    const hidden = useAssembly((state) => state.hidden);

    return (
        <Canvas
            shadows="percentage"
            resize={{ debounce: 0 }}
            dpr={[1, 2]}
            camera={{ position: [4, 9, 10], fov: 36 }}
            onPointerMissed={() => useAssembly.getState().select(null)}
            fallback={<p>WebGL is unavailable. Enable hardware acceleration and reload.</p>}
        >
            <Controls prepared={prepared} course={Boolean(track)} />
            {track && prepared && <primitive object={track.group} position={prepared.offset} scale={prepared.scale} />}
            <hemisphereLight args={['#ffffff', '#dce6fa', 1.35]} />
            <directionalLight castShadow={Boolean(track)} shadow-intensity={0.24} shadow-mapSize={[1024, 1024]} shadow-bias={-0.0002} position={[3, 12, 3]} intensity={1.65} />
            <directionalLight position={[-3, 3, -4]} intensity={0.95} />
            <Environment resolution={128}>
                <Lightformer position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[10, 7, 1]} intensity={1.3} />
                <Lightformer position={[-6, 1, 0]} rotation-y={Math.PI / 2} scale={[8, 2, 1]} intensity={4} />
                <Lightformer position={[0, 2, -6]} scale={[12, 3, 1]} intensity={3} />
                <Lightformer position={[5, 1, 4]} rotation-y={-Math.PI / 2} scale={[6, 5, 1]} intensity={2} />
            </Environment>
            {prepared && (
                <>
                    <Model prepared={prepared} />
                    {fixtures && (
                        <group position={prepared.offset} scale={prepared.scale}>
                            {fixtures.map(({ id, shape, transform: { position: p, rotation: q } }) =>
                                shape.type === 'box' || shape.type === 'sphere' ? (
                                    <mesh receiveShadow key={id} position={[p.x, p.y, p.z]} quaternion={[q.x, q.y, q.z, q.w]}>
                                        {shape.type === 'box' ? <boxGeometry args={[shape.size.x, shape.size.y, shape.size.z]} /> : <sphereGeometry args={[shape.radius]} />}
                                        <meshStandardMaterial color={dark ? '#3d4756' : '#c4ccd5'} roughness={0.96} />
                                    </mesh>
                                ) : null,
                            )}
                        </group>
                    )}
                    {!track && !moving && !sketching && (
                        <ContactShadows
                            key={prepared.parts[0].geometry.uuid + hidden.join(',')}
                            position-y={-0.01}
                            opacity={dark ? 0.14 : 0.2}
                            scale={10}
                            blur={2.8}
                            far={0.65}
                            frames={1}
                        />
                    )}
                </>
            )}
            {grid && (
                <Grid
                    args={[2, 2]}
                    position-y={track && prepared ? prepared.offset.y + floor * prepared.scale - 0.03 : -0.03}
                    followCamera
                    infiniteGrid
                    cellSize={0.5}
                    sectionSize={2.5}
                    fadeDistance={420}
                    fadeStrength={6}
                    cellColor={dark ? '#23272e' : '#dfe2e8'}
                    sectionColor={dark ? '#383e48' : '#bdc3cf'}
                    cellThickness={0.55}
                    sectionThickness={0.85}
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
    );
}
