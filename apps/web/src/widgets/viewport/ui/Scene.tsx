import { useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, GizmoHelper, GizmoViewport, Grid, Lightformer, OrbitControls } from '@react-three/drei';
import { Vector3 } from 'three';

import { useAssembly } from '@/entities/assembly';
import { playback } from '@/entities/simulation';
import { useCameraCommand } from '@/features/control-camera';
import { useTheme } from '@/shared/components/theme';

import { Drive } from './Drive';

function Controls() {

    const ref = useRef<ComponentRef<typeof OrbitControls>>(null);

    const aspectScale = useThree(({ size }) => Math.max(1, size.height / Math.max(1, size.width)));

    const previousScale = useRef(aspectScale);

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

            const left = target === 'wheel' || target === 'output';

            const right = target === 'pinion' || target === 'input';

            const framing = { wheel: 9, output: 4, pinion: 5.8, input: 4, plate: 15, bolts: 15, bearings: 11 };

            const distance = previousScale.current * (target ? framing[target] : 16);

            controls.target.set(left ? -1.05 : right ? 2.1 : 0, left || right ? 1 : 0.6, 0);
            controls.object.position.copy(new Vector3(4, 9, 10).setLength(distance).add(controls.target));
            controls.update();
        }

        frame({ target: null });

        return useCameraCommand.subscribe(frame);
    }, []);
    useFrame((_, delta) => playback.advance(delta));

    return <OrbitControls ref={ref} makeDefault minDistance={2} maxDistance={60} />;
}

export default function Scene({ grid }: { grid: boolean }) {

    const { dark } = useTheme();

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
            <Controls />
            <ambientLight intensity={0.55} />
            <directionalLight castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0002} position={[3, 10, 4]} intensity={2.2} />
            <directionalLight position={[-3, 5, -4]} intensity={1.4} />
            <Environment resolution={128}>
                <Lightformer position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[10, 7, 1]} intensity={1.3} />
                <Lightformer position={[-6, 1, 0]} rotation-y={Math.PI / 2} scale={[8, 2, 1]} intensity={4} />
                <Lightformer position={[0, 2, -6]} scale={[12, 3, 1]} intensity={3} />
                <Lightformer position={[5, 1, 4]} rotation-y={-Math.PI / 2} scale={[6, 5, 1]} intensity={2} />
            </Environment>
            <Drive />
            <ContactShadows key={hidden.join(',')} position-y={-0.01} opacity={0.75} scale={14} blur={2} far={3} frames={1} />
            {grid && (
                <Grid
                    position-y={-0.03}
                    infiniteGrid
                    cellSize={0.5}
                    sectionSize={2.5}
                    fadeDistance={32}
                    cellColor={dark ? '#353941' : '#bfc4ce'}
                    sectionColor={dark ? '#555b65' : '#959ca8'}
                    sectionThickness={1}
                />
            )}
            <GizmoHelper alignment="bottom-left" margin={[57, 57]}>
                <GizmoViewport scale={30} axisColors={['#ee7579', '#79cb9b', '#6b97ff']} labelColor="black" />
            </GizmoHelper>
        </Canvas>
    );
}
