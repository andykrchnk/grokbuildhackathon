import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { type Group, Quaternion } from 'three';

import { playback, useSimulation } from '@/entities/simulation';
import { useAssembly, prepareModel } from '@/entities/assembly';

export function Model({ prepared }: { prepared: ReturnType<typeof prepareModel> }) {

    const { hidden, selected, select } = useAssembly();

    const group = useRef<Group>(null);

    const target = useMemo(() => new Quaternion(), []);

    useFrame((_, delta) => {

        if (!group.current) return;
        playback.advance(delta);

        const { time, result } = useSimulation.getState();

        const index = result ? time / result.config.timeStep : 0;

        const frame = result?.frames[Math.floor(index)];

        const next = result?.frames[Math.ceil(index)];

        for (const [i, part] of prepared.parts.entries()) {

            const mesh = group.current.children[i];

            const from = frame?.transforms[part.id] ?? part.transform;

            const to = next?.transforms[part.id] ?? from;

            const fraction = index - Math.floor(index);

            mesh.position.copy(from.position).lerp(to.position, fraction);

            const a = from.rotation,
                b = to.rotation;

            mesh.quaternion.set(a.x, a.y, a.z, a.w).slerp(target.set(b.x, b.y, b.z, b.w), fraction);
        }
    }, -2);

    return (
        <group ref={group} position={prepared.offset} scale={prepared.scale}>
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
                    <meshStandardMaterial color={color} metalness={0.55} roughness={0.35} emissive="#337aff" emissiveIntensity={selected === id ? 0.65 : 0} />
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
