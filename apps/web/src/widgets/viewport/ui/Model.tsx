import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { type Group, Quaternion } from 'three';

import { playback, useSimulation } from '@/entities/simulation';
import { useAssembly, prepareModel } from '@/entities/assembly';

export function Model({ prepared }: { prepared: ReturnType<typeof prepareModel> }) {

    const { hidden, selected, select, model } = useAssembly();

    const group = useRef<Group>(null);

    const mounted = useRef(false);

    const target = useMemo(() => new Quaternion(), []);

    useFrame((_, delta) => {

        if (!group.current) return;

        const fit = mounted.current && model && 'sketch' in model ? 1 - Math.exp(-18 * delta) : 1;

        mounted.current = true;
        group.current.position.lerp(prepared.offset, fit);

        const scale = group.current.scale.x;

        group.current.scale.setScalar(scale + (prepared.scale - scale) * fit);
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
        <group ref={group}>
            {prepared.parts.map(({ id, geometry, color }) => (
                <mesh
                    key={id}
                    visible={!hidden.includes(id)}
                    castShadow
                    geometry={geometry}
                    onClick={(event) => {

                        if (event.delta > 4) return;
                        event.stopPropagation();
                        select(id);
                    }}
                >
                    <meshStandardMaterial color={color} metalness={0.32} roughness={0.48} emissive="#337aff" emissiveIntensity={selected === id ? 0.65 : 0} />
                </mesh>
            ))}
        </group>
    );
}

export function usePreparedModel() {

    const model = useAssembly((state) => state.model);

    const prepared = useMemo(() => model && prepareModel(model), [model]);

    useEffect(
        () => () => {

            prepared?.parts.forEach(({ geometry }) => geometry.dispose());
        },
        [prepared],
    );

    return prepared;
}
