import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';

import type { Experiment } from '@repo/types';

export type Course = Pick<Experiment, 'environment' | 'objectives'>;

// Both the viewport and the review camera see the same frozen, metre-scale colliders.
export function buildCourse(course: Course, start: number, dark: boolean) {

    const group = new Group();

    const geometry = new BoxGeometry();

    const surface = new MeshStandardMaterial({ color: dark ? '#3d4756' : '#c4ccd5', roughness: 0.96 });

    const marking = new MeshStandardMaterial({ color: dark ? '#95a4b8' : '#79879a' });

    const finish = new MeshStandardMaterial({ color: dark ? '#50dfb1' : '#11845e' });

    const target = course.objectives.find((o) => o.metric === 'forwardDistance')?.target;

    for (const { id, shape, transform } of course.environment.objects) {

        if (shape.type !== 'box') continue;

        const { x, y, z } = shape.size;

        const { position, rotation } = transform;

        const section = new Group();

        section.position.copy(position);
        section.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
        group.add(section);

        const deck = new Mesh(geometry, surface);

        deck.scale.set(x, y, z);
        deck.receiveShadow = true;
        section.add(deck);
        function stripe(along: number, across: number, length: number, width: number, material = marking) {

            const mesh = new Mesh(geometry, material);

            mesh.position.set(along, y / 2 + 0.001, across);
            mesh.scale.set(length, 0.002, width);
            mesh.receiveShadow = true;
            section.add(mesh);
        }

        for (const side of [-1, 1]) {

            stripe(0, side * (z / 2 - 0.05), x, 0.018);

            for (let i = 0; i < Math.min(200, Math.floor(x * 2)); i++) {

                stripe(-x / 2 + i / 2 + 0.02, side * (z / 2 - 0.115), 0.012, i % 2 ? 0.055 : 0.11);
            }
        }

        if (id === 'platform' && target !== undefined) {

            const line = start + target - position.x;

            if (Math.abs(line) < x / 2) {

                stripe(line, 0, 0.055, z - 0.16, finish);
                stripe(line + 0.09, 0, 0.014, z - 0.16, finish);
            }
        }
    }

    return {
        group,
        dispose() {

            geometry.dispose();
            surface.dispose();
            marking.dispose();
            finish.dispose();
        },
    };
}
