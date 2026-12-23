import type { CompiledDesign, MeshData, Vector3, Transform } from '@repo/types';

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

type Solid = { volume: number; min: Vector3; max: Vector3 };

// CAD faces duplicate rim vertices. Weld coincident points before finding
// separate shells. An enclosed cavity has inward-facing triangles.
// Answers with the solids beside the largest one, the biggest first.
function looseSolids({ vertices, triangles }: MeshData) {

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

    const solids = new Map<number, Solid>();

    for (const [a, b, c] of triangles) {

        const shell = root(a);

        const solid = solids.get(shell) ?? { volume: 0, min: vertices[a], max: vertices[a] };

        const corners = [solid.min, solid.max, vertices[a], vertices[b], vertices[c]];

        const reach = (pick: (...values: number[]) => number) => ({
            x: pick(...corners.map((p) => p.x)),
            y: pick(...corners.map((p) => p.y)),
            z: pick(...corners.map((p) => p.z)),
        });

        solids.set(shell, { volume: solid.volume + dot(vertices[a], cross(vertices[b], vertices[c])), min: reach(Math.min), max: reach(Math.max) });
    }

    return [...solids.values()]
        .filter(({ volume }) => volume > 1e-15)
        .sort((a, b) => b.volume - a.volume)
        .slice(1);
}

// Says where the loose solids are, in the millimetres of design.ts, because the name of
// the part alone does not tell a model which of its many shapes hangs in the air.
function whereabouts(loose: Solid[]) {

    const mm = (value: number) => String(Number((value * 1000).toFixed(1)));

    const places = loose.slice(0, 3).map(({ min, max }) => (['x', 'y', 'z'] as const).map((axis) => `${axis} ${mm(min[axis])} to ${mm(max[axis])}`).join(', '));

    return `${loose.length} loose at ${places.join('; ')} mm${loose.length > places.length ? '; and more' : ''}`;
}

// Every hinge is compared with every triangle of its two parts, on the thread that answers everybody.
const MAX_MS = 2000;

export function inspectDesign(design: CompiledDesign, maxMs = MAX_MS) {

    const end = performance.now() + maxMs;

    const parts = new Map(design.parts.map((part) => [part.id, part]));

    const warnings: string[] = [];

    const endpoints = new Set(design.joints.flatMap((j) => [j.partA, j.partB]));

    for (const part of design.parts) {

        const loose = endpoints.has(part.id) ? looseSolids(part.mesh) : [];

        if (loose.length) warnings.push(`${part.id}: disconnected solids, ${whereabouts(loose)}. Fuse each of them to the rest of the part with positive overlap.`);
    }

    for (const [index, joint] of design.joints.entries()) {

        if (performance.now() >= end) {

            warnings.push(`Only ${index} of ${design.joints.length} joints could be checked in time. Use fewer joints, or simplify the parts they connect.`);
            break;
        }

        const { id, partA, partB, frameA, frameB } = joint;

        const a = parts.get(partA),
            b = parts.get(partB);

        if (!a || !b) throw new Error('Missing joint endpoint');

        const left = frameA.position,
            right = frameB.position;

        const gap = length(sub(add(a.transform.position, rotate(a.transform, left)), add(b.transform.position, rotate(b.transform, right))));

        const label = id + ' (' + partA + ' / ' + partB + '): ';

        if (gap > tolerance) warnings.push(label + 'anchors differ by ' + (gap * 1000).toFixed(2) + ' mm. Align them within 0.5 mm.');

        if (joint.type !== 'fixed' && [frameA, frameB].some(({ rotation }) => Math.abs(rotation.w) < 0.999999))
            warnings.push(label + 'a moving joint needs unrotated frames. Set both frame rotations to 0, 0, 0, 1 and turn the axis instead.');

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

            for (const [part, anchor] of [
                [a, left],
                [b, right],
            ] as const)
                if (!supported(part.mesh, anchor)) warnings.push(label + part.id + ' has no material at its anchor.');
        }
    }

    return { partIds: [...parts.keys()], jointIds: design.joints.map((j) => j.id), warnings };
}
