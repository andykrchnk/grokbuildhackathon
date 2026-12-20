import type { CompiledDesign, Part, MeshData, Vector3, Transform } from '@repo/types';

const add = (a: Vector3, b: Vector3) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

const sub = (a: Vector3, b: Vector3) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

const scale = (a: Vector3, k: number) => ({ x: a.x * k, y: a.y * k, z: a.z * k });

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

const cross = (a: Vector3, b: Vector3) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

const length = (a: Vector3) => Math.hypot(a.x, a.y, a.z);

function rotate({ rotation: q }: Transform, v: Vector3) {

    const t = scale(cross(q, v), 2);

    return add(v, add(scale(t, q.w), cross(q, t)));
}

// First oriented triangle hit distinguishes material around a pin center
// (exit) from the wall of an empty bore (entry). Use CAD faces, never hulls.
function hit(mesh: MeshData, origin: Vector3, ray: Vector3) {

    let distance = Infinity;

    let exit = false;

    for (const [i, j, k] of mesh.triangles) {

        const a = mesh.vertices[i],
            u = sub(mesh.vertices[j], a),
            v = sub(mesh.vertices[k], a);

        const p = cross(ray, v),
            det = dot(u, p);

        if (Math.abs(det) < 1e-16) continue;

        const t = sub(origin, a),
            x = dot(t, p) / det;

        if (x < -1e-7 || x > 1 + 1e-7) continue;

        const q = cross(t, u),
            y = dot(ray, q) / det;

        if (y < -1e-7 || x + y > 1 + 1e-7) continue;

        const d = dot(v, q) / det;

        if (d >= 0 && d < distance) {

            distance = d;
            exit = det < 0;
        }
    }

    return { distance, exit };
}

const axes = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 },
];

const tolerance = 0.0005;

function bearing(mesh: MeshData, origin: Vector3, axis: Vector3) {

    const tangent = cross(axis, Math.abs(axis.x) < 0.8 ? axes[0] : axes[1]);

    const u = scale(tangent, 1 / length(tangent)),
        v = cross(axis, u);

    const samples = Array.from({ length: 12 }, (_, i) => {

        const angle = ((i + 0.25) * Math.PI) / 6;

        return hit(mesh, origin, add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle))));
    });

    const first = samples[0];

    if (samples.some((s) => !Number.isFinite(s.distance) || s.exit !== first.exit || Math.abs(s.distance - first.distance) > first.distance * 0.04)) return;

    return { exit: first.exit, distances: samples.map((s) => s.distance) };
}

function supported(mesh: MeshData, origin: Vector3) {

    return axes.some((axis) =>
        [axis, scale(axis, -1)].some((ray) => {

            const h = hit(mesh, origin, ray);

            return h.exit || h.distance <= tolerance;
        }),
    );
}

// A prismatic datum can lie between two rails. Locate the nearest rail in
// the anchor cross-section and require matching bores on both sides.
function pairedGuide(guide: Part, anchor: Vector3, carriage: Part, axis: Vector3) {

    const { mesh } = guide;

    let nearest: Vector3 | undefined;

    let distance = Infinity;

    for (const face of mesh.triangles) {

        for (let i = 0; i < 3; i++) {

            const start = sub(mesh.vertices[face[i]], anchor);

            const end = sub(mesh.vertices[face[(i + 1) % 3]], anchor);

            const a = dot(start, axis),
                b = dot(end, axis);

            if (a > 0 || b <= 0) continue;

            const offset = add(start, scale(sub(end, start), a / (a - b)));

            const d = length(offset);

            if (d < distance) {

                nearest = offset;
                distance = d;
            }
        }
    }

    if (!nearest || distance <= tolerance) return false;

    const ray = scale(nearest, 1 / distance);

    const inside = add(anchor, scale(ray, distance + 1e-8));

    const far = hit(mesh, inside, ray);

    if (!far.exit) return false;

    // The nearest tessellated vertex can miss the exact diameter. Bisect
    // a perpendicular chord to recover the rail center before sampling.
    const middle = add(inside, scale(ray, far.distance / 2));

    const normal = cross(axis, ray);

    const forward = hit(mesh, middle, normal),
        back = hit(mesh, middle, scale(normal, -1));

    if (!forward.exit || !back.exit) return false;

    const center = add(middle, scale(normal, (forward.distance - back.distance) / 2));

    const offset = sub(center, anchor);

    const worldAxis = rotate(guide.transform, axis);

    if (dot(worldAxis, rotate(carriage.transform, axis)) < 0.99999) return false;

    const q = carriage.transform.rotation;

    const inverse = { position: carriage.transform.position, rotation: { x: -q.x, y: -q.y, z: -q.z, w: q.w } };

    return [1, -1].every((sign) => {

        const origin = add(anchor, scale(offset, sign));

        const rail = bearing(mesh, origin, axis);

        if (!rail?.exit) return false;

        // A single circular section can also describe a ball or a boss.
        // Check a short axial span and require a cylindrical fit throughout.
        const radius = rail.distances[0];

        return [-0.5, 0, 0.5].every((fraction) => {

            const point = add(origin, scale(axis, fraction * radius));

            const section = fraction === 0 ? rail : bearing(mesh, point, axis);

            if (!section?.exit || Math.abs(section.distances[0] - radius) > radius * 0.04) return false;

            const world = add(guide.transform.position, rotate(guide.transform, point));

            const local = rotate(inverse, sub(world, carriage.transform.position));

            const bore = bearing(carriage.mesh, local, axis);

            if (!bore || bore.exit) return false;

            return Math.min(...bore.distances) > Math.max(...section.distances) && Math.max(...bore.distances) - Math.min(...section.distances) <= tolerance;
        });
    });
}

// CAD faces duplicate rim vertices. Weld coincident points before finding
// separate shells. An enclosed cavity has inward-facing triangles.
function detachedSolid({ vertices, triangles }: MeshData) {

    const points = new Map<string, number>();

    const parents = vertices.map(({ x, y, z }, i) => {

        const key = [x, y, z].map((v) => Math.round(v * 1e7)).join(',');

        const index = points.get(key) ?? i;

        points.set(key, index);

        return index;
    });

    function root(i: number) {

        while (parents[i] !== i) {

            parents[i] = parents[parents[i]];
            i = parents[i];
        }

        return i;
    }

    for (const [a, b, c] of triangles) {

        const first = root(a);

        parents[root(b)] = first;
        parents[root(c)] = first;
    }

    const volumes = new Map<number, number>();

    for (const [a, b, c] of triangles) {

        const shell = root(a);

        volumes.set(shell, (volumes.get(shell) ?? 0) + dot(vertices[a], cross(vertices[b], vertices[c])));
    }

    return [...volumes.values()].filter((v) => v > 1e-15).length > 1;
}

export function inspectDesign(design: CompiledDesign) {

    const parts = new Map(design.parts.map((part) => [part.id, part]));

    const warnings: string[] = [];

    const endpoints = new Set(design.joints.flatMap((j) => [j.partA, j.partB]));

    for (const part of design.parts) {

        if (endpoints.has(part.id) && detachedSolid(part.mesh)) warnings.push(part.id + ': disconnected solids. Fuse the pin or hub to its support with positive overlap.');
    }

    for (const joint of design.joints) {

        const { id, partA, partB, frameA, frameB } = joint;

        const a = parts.get(partA),
            b = parts.get(partB);

        if (!a || !b) throw new Error('Missing joint endpoint');

        const left = frameA.position,
            right = frameB.position;

        const gap = length(sub(add(a.transform.position, rotate(a.transform, left)), add(b.transform.position, rotate(b.transform, right))));

        const label = id + ' (' + partA + ' / ' + partB + '): ';

        if (gap > tolerance) warnings.push(label + 'anchors differ by ' + (gap * 1000).toFixed(2) + ' mm. Align them within 0.5 mm.');

        if (joint.type === 'revolute') {

            if (dot(rotate(a.transform, joint.axis), rotate(b.transform, joint.axis)) < 0.99999) warnings.push(label + 'align the hinge axes.');

            const p = bearing(a.mesh, left, joint.axis),
                q = bearing(b.mesh, right, joint.axis);

            if (!p || !q || p.exit === q.exit)
                warnings.push(label + 'model a solid pin on one part and a concentric through-bore on the other. Place both anchors midway through the bore.');
            else {

                const gaps = p.distances.map((d, i) => (p.exit ? q.distances[i] - d : d - q.distances[i]));

                const clearance = Math.min(...gaps) <= 0 ? Math.min(...gaps) : Math.max(...gaps);

                if (clearance <= 0 || clearance > tolerance) warnings.push(label + 'radial clearance ' + (clearance * 1000).toFixed(2) + ' mm. Use 0.2 mm.');
            }
        } else {

            for (const [part, anchor, other] of [
                [a, left, b],
                [b, right, a],
            ] as const)
                if (!supported(part.mesh, anchor) && !(joint.type === 'prismatic' && pairedGuide(part, anchor, other, joint.axis)))
                    warnings.push(label + part.id + ' has no material at its anchor.');
        }
    }

    return { partIds: [...parts.keys()], jointIds: design.joints.map((j) => j.id), warnings };
}
