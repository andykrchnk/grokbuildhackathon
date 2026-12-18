import { Box3, Vector3, AmbientLight, Color, DirectionalLight, DoubleSide, Group, Mesh, MeshStandardMaterial, OrthographicCamera, Scene, WebGLRenderer } from 'three';

import type { DesignPreview } from '@repo/types';

import { buildCourse, type Course } from './course';
import { prepareModel } from './geometry';

// Use the requested geometry, independent of the user's camera, hidden parts and playback.
export function renderReview(model: DesignPreview, course?: Course | null): string | null {

    const prepared = prepareModel(model);

    const materials: MeshStandardMaterial[] = [];

    let track: ReturnType<typeof buildCourse> | undefined;

    let renderer: WebGLRenderer | undefined;

    try {

        renderer = new WebGLRenderer({ antialias: true });
        renderer.setSize(1024, 512, false);

        const scene = new Scene();

        scene.background = new Color('#15191f');

        const light = new DirectionalLight(0xffffff, 2.3);

        light.position.set(3, 6, 5);

        const group = new Group();

        group.position.copy(prepared.offset).sub(prepared.center);
        group.scale.setScalar(prepared.scale);
        scene.add(group, light, new AmbientLight(0xffffff, 1.3));

        for (const { geometry, color, transform } of prepared.parts) {

            const material = new MeshStandardMaterial({ color, side: DoubleSide });

            materials.push(material);

            const mesh = new Mesh(geometry, material);

            const { position: p, rotation: q } = transform;

            mesh.position.set(p.x, p.y, p.z);
            mesh.quaternion.set(q.x, q.y, q.z, q.w);
            group.add(mesh);
        }

        const camera = new OrthographicCamera(-3.85, 3.85, 3.85, -3.85, 0.01, 100);

        renderer.setScissorTest(true);

        if (model.samples) {

            const poses = model.samples;

            const bounds = new Box3();

            function pose(index: number) {

                group.children.forEach((mesh, i) => {

                    const { position: p, rotation: q } = poses[index][prepared.parts[i].id];

                    mesh.position.set(p.x, p.y, p.z);
                    mesh.quaternion.set(q.x, q.y, q.z, q.w);
                });
                group.updateMatrixWorld(true);
            }

            group.position.set(0, 0, 0);
            group.scale.setScalar(1);

            for (let i = 0; i < poses.length; i++) {

                pose(i);
                bounds.expandByObject(group);
            }

            const scale = 7 / bounds.getSize(new Vector3()).length();

            group.scale.setScalar(scale);
            group.position.copy(bounds.getCenter(new Vector3())).multiplyScalar(-scale);

            if (course) {

                track = buildCourse(course, poses[0].chassis?.position.x ?? 0, true);
                track.group.position.copy(group.position);
                track.group.scale.copy(group.scale);
                scene.add(track.group);
            }

            camera.position.set(2, 2, 10);
            camera.lookAt(0, 0, 0);

            for (let i = 0; i < poses.length; i++) {

                pose(i);

                const x = (i % 4) * 256,
                    y = i < 4 ? 256 : 0;

                renderer.setViewport(x, y, 256, 256);
                renderer.setScissor(x, y, 256, 256);
                renderer.render(scene, camera);
            }
        } else
            for (const [x, y, z, offset] of [
                [0, 0, 10, 0],
                [6, 5, 8, 512],
            ]) {

                camera.position.set(x, y, z);
                camera.lookAt(0, 0, 0);
                renderer.setViewport(offset, 0, 512, 512);
                renderer.setScissor(offset, 0, 512, 512);
                renderer.render(scene, camera);
            }

        if (renderer.getContext().isContextLost()) return null;

        return renderer.domElement.toDataURL('image/png').split(',')[1] || null;
    } catch {

        return null;
    } finally {

        track?.dispose();

        for (const material of materials) material.dispose();

        for (const { geometry } of prepared.parts) geometry.dispose();
        renderer?.dispose();
        renderer?.forceContextLoss();
    }
}
