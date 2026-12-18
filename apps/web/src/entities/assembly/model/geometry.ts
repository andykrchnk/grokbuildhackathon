import { Matrix4, Box3, BufferGeometry, Float32BufferAttribute, Quaternion, Vector3 } from 'three';

import type { DesignPreview } from '@repo/types';

// Keep the source in metres. Only the displayed copy is fitted to the preview grid.
export function prepareModel(model: DesignPreview) {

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
