import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { type Group, Matrix4, Box3, BufferGeometry, Float32BufferAttribute, Quaternion, Vector3 } from 'three';

import { playback, useSimulation } from '@/entities/simulation';
import { useAssembly } from '@/entities/assembly';
import type { DesignPreview } from '@repo/types';

// Keep the source in metres. Only the displayed copy is fitted to the preview grid.
function prepareModel(model: DesignPreview) {

    const bounds = new Box3();

    const parts = model.parts.map(({ id, mesh, transform }, index) => {

        const geometry = new BufferGeometry();

        geometry.setAttribute(
            'position',
            new Float32BufferAttribute(
                mesh.vertices.flatMap(({ x, y, z }) => [x, y, z]),
                3,
            ),
        );
        geometry.setIndex(mesh.triangles.flat());

        const { rotation, position } = transform;

        geometry.computeBoundingBox();
        geometry.computeVertexNormals();

        const matrix = new Matrix4().makeRotationFromQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w)).setPosition(position.x, position.y, position.z);

        if (geometry.boundingBox) bounds.union(geometry.boundingBox.clone().applyMatrix4(matrix));
        geometry.computeBoundingSphere();

        const sphere = geometry.boundingSphere?.clone().applyMatrix4(matrix);

        const color = ['#bac6d5', '#427fff', '#697888', '#c0925a'][index % 4];

        return { id, geometry, color, transform, sphere };
    });

    const center = bounds.getCenter(new Vector3());

    center.y = bounds.min.y;

    const scale = 7 / Math.max(bounds.getSize(new Vector3()).length(), 1e-9);

    for (const { sphere } of parts) {

        if (!sphere) continue;
        sphere.center.sub(center).multiplyScalar(scale);
        sphere.radius *= scale;
    }

    return { parts, scale, offset: center.multiplyScalar(-scale), center: new Vector3(0, (bounds.getSize(new Vector3()).y * scale) / 2, 0) };
}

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
    });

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
