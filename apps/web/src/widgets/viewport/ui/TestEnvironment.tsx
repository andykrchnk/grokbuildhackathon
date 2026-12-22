import { useEffect, useMemo } from 'react';
import { BoxGeometry, BufferGeometry, Float32BufferAttribute, SphereGeometry, Vector3 } from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';

import type { Environment, EnvironmentShape } from '@repo/types';

// Quiet, matte stand-ins for the fixed world the simulation uses. The floor is
// close to the stage colour so it reads as ground, raised features a step
// darker (lighter in dark theme) so a ramp or wall stays legible beside parts.
const palette = {
    light: { ground: '#c9cdd4', feature: '#9ea5af' },
    dark: { ground: '#16181b', feature: '#3a3f47' },
};

function geometryOf(shape: EnvironmentShape): BufferGeometry {

    switch (shape.type) {
        case 'box':
            return new BoxGeometry(shape.size.x, shape.size.y, shape.size.z);
        case 'sphere':
            return new SphereGeometry(shape.radius, 32, 16);
        case 'convexHull':
            return new ConvexGeometry(shape.points.map(({ x, y, z }) => new Vector3(x, y, z)));
        case 'mesh': {

            const geometry = new BufferGeometry();

            geometry.setAttribute(
                'position',
                new Float32BufferAttribute(
                    shape.mesh.vertices.flatMap(({ x, y, z }) => [x, y, z]),
                    3,
                ),
            );
            geometry.setIndex(shape.mesh.triangles.flat());
            geometry.computeVertexNormals();

            return geometry;
        }
    }
}

/** A large flat slab whose top is the y = 0 plane: the floor, not an obstacle. */
function isFloor({ shape, transform }: Environment['objects'][number]) {

    return shape.type === 'box' && Math.abs(transform.position.y + shape.size.y / 2) < 1e-6 && Math.min(shape.size.x, shape.size.z) >= 1 && shape.size.y <= 0.5;
}

/**
 * Renders the experiment's environment colliders in world metres. Mount it in
 * the model's fitted space (Model's `children`), so ramps and the design line
 * up exactly. Not interactive: no handlers, so it is never picked or selected.
 */
export function TestEnvironment({ environment, dark }: { environment: Environment; dark: boolean }) {

    const items = useMemo(
        () =>
            environment.objects.map((object) => {

                const floor = isFloor(object);

                return { id: object.id, floor, color: object.color, transform: object.transform, geometry: geometryOf(object.shape) };
            }),
        [environment],
    );

    useEffect(
        () => () => {

            for (const { geometry } of items) geometry.dispose();
        },
        [items],
    );

    const colors = dark ? palette.dark : palette.light;

    return (
        <group name="test-environment">
            {items.map(({ id, floor, color, transform: { position, rotation }, geometry }) => (
                <mesh
                    key={id}
                    geometry={geometry}
                    position={[position.x, position.y, position.z]}
                    quaternion={[rotation.x, rotation.y, rotation.z, rotation.w]}
                    castShadow={!floor}
                    receiveShadow
                >
                    {/* Pushed back in depth: a design's own floor plate at y = 0 draws over the world instead of flickering with it. */}
                    <meshStandardMaterial
                        color={color ?? (floor ? colors.ground : colors.feature)}
                        roughness={0.95}
                        metalness={0}
                        envMapIntensity={0.35}
                        polygonOffset
                        polygonOffsetFactor={2}
                        polygonOffsetUnits={2}
                    />
                </mesh>
            ))}
        </group>
    );
}
