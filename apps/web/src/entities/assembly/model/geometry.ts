import { BoxGeometry, CylinderGeometry, Matrix4, Box3, BufferGeometry, Float32BufferAttribute, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import type { SketchPart } from '@repo/types';

import type { AssemblyView } from './drive.ts';

function sketchGeometry({ shapes }: SketchPart) {

    const pieces = shapes.map((shape) => {

        if (shape.type === 'box') return new BoxGeometry(...shape.size).translate(...shape.center);

        const start = new Vector3(...shape.from);

        const end = new Vector3(...shape.to);

        const delta = end.clone().sub(start);

        const center = start.lerp(end, 0.5);

        return new CylinderGeometry(shape.radius, shape.radius, delta.length(), 24)
            .applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), delta.normalize()))
            .translate(center.x, center.y, center.z);
    });

    const merged = mergeGeometries(pieces);

    for (const piece of pieces) piece.dispose();

    return merged.scale(0.001, 0.001, 0.001);
}

// Keep the source in metres. Only the displayed copy is fitted to the preview grid.
export function prepareModel(model: AssemblyView) {

    const bounds = new Box3();

    const rover = model.parts.some((p) => p.id === 'chassis') && model.parts.some((p) => /wheel|^(front|rear)[-_]/i.test(p.id));

    const parts = model.parts.map((part, index) => {

        const { id } = part;

        const transform = 'shapes' in part ? { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } : part.transform;

        const geometry = 'shapes' in part ? sketchGeometry(part) : new BufferGeometry();

        if ('mesh' in part) {

            geometry.setAttribute(
                'position',
                new Float32BufferAttribute(
                    part.mesh.vertices.flatMap(({ x, y, z }) => [x, y, z]),
                    3,
                ),
            );
            geometry.setIndex(part.mesh.triangles.flat());
        }

        const { rotation, position } = transform;

        geometry.computeBoundingBox();
        geometry.computeVertexNormals();

        const matrix = new Matrix4().makeRotationFromQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w)).setPosition(position.x, position.y, position.z);

        if (geometry.boundingBox) bounds.union(geometry.boundingBox.clone().applyMatrix4(matrix));
        geometry.computeBoundingSphere();

        const sphere = geometry.boundingSphere?.clone().applyMatrix4(matrix);

        const color = rover && /wheel|^(front|rear)[-_]/i.test(id) ? '#324155' : rover && id === 'chassis' ? '#6599eb' : ['#bac6d5', '#427fff', '#697888', '#c0925a'][index % 4];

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
