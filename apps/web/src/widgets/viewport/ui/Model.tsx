import { useEffect, useMemo } from 'react';
import { Box3, BufferGeometry, Float32BufferAttribute, Quaternion, Vector3 } from 'three';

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

        geometry.applyQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w));
        geometry.translate(position.x, position.y, position.z);
        geometry.computeBoundingBox();

        if (geometry.boundingBox) bounds.union(geometry.boundingBox);
        geometry.computeVertexNormals();

        const color = ['#bac6d5', '#427fff', '#697888', '#c0925a'][index % 4];

        return { id, geometry, color };
    });

    const center = bounds.getCenter(new Vector3());

    center.y = bounds.min.y;

    const scale = 7 / Math.max(bounds.getSize(new Vector3()).length(), 1e-9);

    for (const { geometry } of parts) {

        geometry.translate(-center.x, -center.y, -center.z);
        geometry.scale(scale, scale, scale);
        geometry.computeBoundingSphere();
    }

    return { parts, center: new Vector3(0, (bounds.getSize(new Vector3()).y * scale) / 2, 0) };
}

export function Model({ prepared }: { prepared: ReturnType<typeof prepareModel> }) {

    const { hidden, selected, select } = useAssembly();

    return (
        <group>
            {prepared.parts.map(({ id, geometry, color }) =>
                hidden.includes(id) ? null : (
                    <mesh
                        key={id}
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
                ),
            )}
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
