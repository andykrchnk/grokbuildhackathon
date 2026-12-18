import { useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, GizmoHelper, GizmoViewport, Grid, Lightformer, OrbitControls } from '@react-three/drei';
import { Vector3 } from 'three';

import { useSimulation } from '@/entities/simulation';
import { useAssembly } from '@/entities/assembly';
import { useCameraCommand } from '@/features/control-camera';
import { useTheme } from '@/shared/components/theme';

import { Model, usePreparedModel } from './Model';

export type GizmoPlacement = 'bottom-right' | 'top-left';

// Corner offsets in px. Top-left (narrow screens) clears the 52px top bar.
const gizmoMargins: Record<GizmoPlacement, [number, number]> = {
    'bottom-right': [64, 64],
    'top-left': [52, 116],
};

function Controls({ prepared }: { prepared: ReturnType<typeof usePreparedModel> }) {

    const ref = useRef<ComponentRef<typeof OrbitControls>>(null);

    const aspectScale = useThree(({ size }) => Math.max(1, size.height / Math.max(1, size.width)));

    const previousScale = useRef(aspectScale);

    const followed = useRef(new Vector3());

    useFrame(() => {

        const controls = ref.current;

        if (!controls) return;

        const { result, time } = useSimulation.getState();

        const key = result?.config.trackPartId;

        const origin = key === 'chassis' ? result?.frames[0].transforms[key]?.position : undefined;

        const index = result ? time / result.config.timeStep : 0;

        const position = origin && result ? result.frames[Math.floor(index)]?.transforms.chassis.position : undefined;

        const next = result?.frames[Math.ceil(index)]?.transforms.chassis?.position ?? position;

        const fraction = index - Math.floor(index);

        const x = origin && position && prepared && next ? (position.x + fraction * (next.x - position.x) - origin.x) * prepared.scale : 0;

        const z = origin && position && prepared && next ? (position.z + fraction * (next.z - position.z) - origin.z) * prepared.scale : 0;

        if (x === followed.current.x && z === followed.current.z) return;
        controls.object.position.sub(followed.current);
        controls.target.sub(followed.current);
        followed.current.set(x, 0, z);
        controls.object.position.add(followed.current);
        controls.target.add(followed.current);
        controls.update();
    });

    const framed = useRef(false);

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

            const distance = previousScale.current * (sphere ? Math.max(0.5, sphere.radius * 4) : 14);

            controls.object.position.copy(new Vector3(4, 7, 10).setLength(distance).add(controls.target));
            controls.update();
        }

        // Fit once when the first model arrives, unless the user already moved the camera.
        if (!interacted.current && !framed.current) frame({ target: null });

        if (prepared) framed.current = true;

        return useCameraCommand.subscribe((command) => {

            interacted.current = true;
            frame(command);
        });
    }, [prepared]);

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

export default function Scene({ grid, gizmo }: { grid: boolean; gizmo: GizmoPlacement }) {

    const prepared = usePreparedModel();

    const { dark } = useTheme();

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
            <Controls prepared={prepared} />
            <ambientLight intensity={0.55} />
            <directionalLight castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0002} position={[3, 10, 4]} intensity={2.2} />
            <directionalLight position={[-3, 5, -4]} intensity={1.4} />
            <Environment resolution={128}>
                <Lightformer position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[10, 7, 1]} intensity={1.3} />
                <Lightformer position={[-6, 1, 0]} rotation-y={Math.PI / 2} scale={[8, 2, 1]} intensity={4} />
                <Lightformer position={[0, 2, -6]} scale={[12, 3, 1]} intensity={3} />
                <Lightformer position={[5, 1, 4]} rotation-y={-Math.PI / 2} scale={[6, 5, 1]} intensity={2} />
            </Environment>
            {prepared && (
                <>
                    <Model prepared={prepared} />
                    {!moving && !sketching && (
                        <ContactShadows key={prepared.parts[0].geometry.uuid + hidden.join(',')} position-y={-0.01} opacity={0.75} scale={14} blur={2} far={3} frames={1} />
                    )}
                </>
            )}
            {grid && (
                <Grid
                    position-y={-0.03}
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
    );
}
