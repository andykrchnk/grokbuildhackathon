import { useEffect, useLayoutEffect, useMemo, useState, useRef, type ReactNode, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { type Group, Quaternion } from 'three';

import { playback, useSimulation } from '@/entities/simulation';
import { createSurfaces, describeLook, prepareModel, pruneShapes, useAssembly, useMaterialTrial, type ShapeCache } from '@/entities/assembly';

/** Outlines are for the eye only: a click goes to the part behind them. */
const ignorePointer = () => undefined;

/** Materials for the life of the canvas, so a new version of a design compiles no shader again. */
function useSurfaces(simple: boolean) {

    const surfaces = useMemo(() => createSurfaces({ simple }), [simple]);

    const height = useThree((state) => state.size.height);

    useLayoutEffect(() => surfaces.resize(height), [surfaces, height]);

    useEffect(() => () => surfaces.dispose(), [surfaces]);

    return surfaces;
}

interface ModelProps {
    prepared: ReturnType<typeof prepareModel>;
    /** Receives the group that holds the parts. */
    group: RefObject<Group | null>;
    /** The cheaper surfaces for phones. */
    simple: boolean;
    children?: ReactNode;
}

/**
 * The design, fitted to the grid. `children` are world-metre scenery (the test
 * environment) that share the fit but sit outside the part group, whose
 * children map one to one onto the parts.
 */
export function Model({ prepared, group, simple, children }: ModelProps) {

    const { hidden, selected, select, model } = useAssembly();

    const trial = useMaterialTrial();

    const surfaces = useSurfaces(simple);

    useEffect(() => surfaces.sweep());

    const scenery = useRef<Group>(null);

    const mounted = useRef(false);

    const target = useMemo(() => new Quaternion(), []);

    useFrame((_, delta) => {

        if (!group.current) return;

        const fit = mounted.current && model && 'sketch' in model ? 1 - Math.exp(-18 * delta) : 1;

        mounted.current = true;
        group.current.position.lerp(prepared.offset, fit);

        const scale = group.current.scale.x;

        group.current.scale.setScalar(scale + (prepared.scale - scale) * fit);
        scenery.current?.position.copy(group.current.position);
        scenery.current?.scale.copy(group.current.scale);
        playback.advance(delta);

        const { time, result, live } = useSimulation.getState();

        const index = result ? time / result.config.timeStep : 0;

        const frame = result?.frames[Math.floor(index)];

        const next = result?.frames[Math.ceil(index)];

        for (const [i, part] of prepared.parts.entries()) {

            const mesh = group.current.children[i];

            const from = live?.transforms[part.id] ?? frame?.transforms[part.id] ?? part.transform;

            const to = live ? from : (next?.transforms[part.id] ?? from);

            const fraction = index - Math.floor(index);

            mesh.position.copy(from.position).lerp(to.position, fraction);

            const a = from.rotation,
                b = to.rotation;

            mesh.quaternion.set(a.x, a.y, a.z, a.w).slerp(target.set(b.x, b.y, b.z, b.w), fraction);
        }
    }, -2);

    return (
        <>
            <group ref={group}>
                {prepared.parts.map((part, index) => {

                    const { id, geometry, edges } = part;

                    const tried = trial.partId === id ? trial.material : null;

                    const look = tried ? describeLook(tried, index) : part.look;

                    const emphasis = selected === id ? 'selected' : 'none';

                    return (
                        <mesh
                            key={id}
                            visible={!hidden.includes(id)}
                            castShadow={look.opacity === 1}
                            receiveShadow
                            geometry={geometry}
                            // A material on trial shows without the glow of the selection.
                            material={surfaces.face(look, tried ? 'none' : emphasis)}
                            onClick={(event) => {

                                if (event.delta > 4) return;
                                event.stopPropagation();
                                select(id);
                            }}
                        >
                            <lineSegments geometry={edges} material={surfaces.edge(look, emphasis)} raycast={ignorePointer} />
                        </mesh>
                    );
                })}
            </group>
            {children && (
                // Starts at the fit, then follows the part group's glide every frame.
                <group ref={scenery} position={prepared.offset} scale={prepared.scale}>
                    {children}
                </group>
            )}
        </>
    );
}

export function usePreparedModel() {

    const model = useAssembly((state) => state.model);

    const [shapes] = useState<ShapeCache>(() => new Map());

    const prepared = useMemo(() => model && prepareModel(model, shapes), [model, shapes]);

    // Parts that did not change keep their shape; the others leave the graphics card.
    useEffect(() => pruneShapes(shapes, prepared ?? undefined), [shapes, prepared]);

    useEffect(() => () => pruneShapes(shapes), [shapes]);

    return prepared;
}
