import { useEffect, useLayoutEffect, useMemo, useState, useRef, type ReactNode, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { type Group, Mesh, Quaternion } from 'three';

import { currentPose, playback } from '@/entities/simulation';
import { createSurfaces, describeLook, prepareModel, pruneShapes, useAssembly, useMaterialTrial, type ShapeCache } from '@/entities/assembly';
import { useStress } from '@/entities/stress';
import { useTheme } from '@/shared/components/theme';

import { ignorePointer, OVERLAY, unseen } from '../lib/stress/heat';
import { pictureOf } from '../lib/stress/picture';
import { clickPart, leavePart, pointAtPart, useTestedPart } from '../lib/stress/stage';

import { ghostLook, StressPart, useStressLines } from './stress';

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

    const tested = useTestedPart();

    // Its own surface makes way for the coloured one as soon as there is an answer.
    const colored = useStress(({ run }) => prepared.parts.some((part) => part.id === tested && pictureOf(run, part)));

    const lines = useStressLines();

    const { dark } = useTheme();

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

        const pose = currentPose();

        const fraction = pose?.fraction ?? 0;

        for (const [i, part] of prepared.parts.entries()) {

            const mesh = group.current.children[i];

            const from = pose?.from[part.id] ?? part.transform;

            const to = pose?.to[part.id] ?? from;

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

                    // During a stress test the tested part already stands out, and blue belongs to the mark that is picked.
                    const emphasis = selected === id && tested === null ? 'selected' : 'none';

                    const isTested = tested === id;

                    // During a stress test the other parts step back.
                    const isGhost = tested !== null && !isTested;

                    const isColored = isTested && colored;

                    const layer = isGhost ? OVERLAY : 0;

                    return (
                        <mesh
                            key={id}
                            visible={!hidden.includes(id)}
                            layers={layer}
                            castShadow={look.opacity === 1 && !isGhost}
                            receiveShadow={!isGhost}
                            geometry={geometry}
                            // A material on trial shows without the glow of the selection.
                            material={isColored ? unseen : isGhost ? surfaces.face(ghostLook(look, dark), 'none') : surfaces.face(look, tried ? 'none' : emphasis)}
                            raycast={isColored ? ignorePointer : Mesh.prototype.raycast}
                            onClick={(event) => {

                                if (event.delta > 4 || clickPart(event, id)) return;
                                event.stopPropagation();
                                select(id);
                            }}
                            onPointerMove={isTested ? pointAtPart : undefined}
                            onPointerOut={isTested ? leavePart : undefined}
                        >
                            <lineSegments
                                geometry={edges}
                                layers={isColored ? OVERLAY : layer}
                                material={isColored ? lines.rest : isGhost ? lines.ghost : surfaces.edge(look, emphasis)}
                                raycast={ignorePointer}
                            />
                            {isTested && <StressPart part={part} outline={lines.rest} />}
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
