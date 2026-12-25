import type { CompiledDesign, MeshData, Vector3, Transform } from '@repo/types';

import { $$measure } from './measure.ts';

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

    const distances = samples.map((s) => s.distance);

    const isRound = samples.every((s) => Number.isFinite(s.distance) && s.exit === first.exit && Math.abs(s.distance - first.distance) <= first.distance * 0.04);

    return { isRound, exit: first.exit, isOpen: samples.every((s) => !s.exit), distances };
}

/** What a part has around the axis of a hinge, so that a model sees which of the two is wrong. */
function found({ isRound, exit, isOpen, distances }: ReturnType<typeof bearing>) {

    const mm = (value: number) => Number((value * 1000).toFixed(1));

    const hits = distances.filter(Number.isFinite);

    if (!hits.length) return 'nothing';

    if (isRound) return (exit ? 'solid material of radius ' : 'a bore of radius ') + mm(Math.min(...hits)) + ' mm';

    if (hits.length < distances.length) return 'material on one side only';

    const range = mm(Math.min(...hits)) + ' to ' + mm(Math.max(...hits)) + ' mm to its surface';

    return isOpen ? 'a hole that is off the axis or not round, ' + range : 'solid material that is not round, ' + range;
}

function supported(mesh: MeshData, origin: Vector3) {

    return axes.some((axis) =>
        [axis, scale(axis, -1)].some((ray) => {

            const h = hit(mesh, origin, ray);

            return h.exit || h.distance <= tolerance;
        }),
    );
}

type Solid = { volume: number; min: Vector3; max: Vector3; triangles: MeshData['triangles'] };

// CAD faces duplicate rim vertices. Weld coincident points before finding
// separate shells. An enclosed cavity has inward-facing triangles.
// Answers with the solids beside the largest one, the biggest first, and with the cavities inside them.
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

    for (const corners of triangles) {

        const [a, b, c] = corners;

        const shell = root(a);

        const solid = solids.get(shell) ?? { volume: 0, min: vertices[a], max: vertices[a], triangles: [] };

        const reached = [solid.min, solid.max, vertices[a], vertices[b], vertices[c]];

        const reach = (pick: (...values: number[]) => number) => ({
            x: pick(...reached.map((p) => p.x)),
            y: pick(...reached.map((p) => p.y)),
            z: pick(...reached.map((p) => p.z)),
        });

        solid.triangles.push(corners);
        solids.set(shell, { ...solid, volume: solid.volume + dot(vertices[a], cross(vertices[b], vertices[c])), min: reach(Math.min), max: reach(Math.max) });
    }

    const shells = [...solids.values()];

    const loose = shells
        .filter(({ volume }) => volume > 1e-15)
        .sort((a, b) => b.volume - a.volume)
        .slice(1);

    const isIn = (inner: Solid, outer: Solid) => (['x', 'y', 'z'] as const).every((k) => inner.min[k] >= outer.min[k] && inner.max[k] <= outer.max[k]);

    return { loose, cavities: shells.filter((shell) => shell.volume < 0 && loose.some((solid) => isIn(shell, solid))) };
}

const facesOf = (mesh: MeshData, loose: Solid[]) => {

    const theirs = new Set(loose.flatMap(({ triangles }) => triangles));

    return mesh.triangles.filter((corners) => !theirs.has(corners));
};

// How far a loose solid is from the body it should belong to, and where. Without it a model
// guesses a new place, builds, and is often still a tenth of a millimetre off.
function gapToBody({ vertices }: MeshData, body: MeshData, solid: Solid, maxMs: number) {

    const place = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const parts = [
        { id: 'loose', mesh: { vertices, triangles: solid.triangles }, transform: place },
        { id: 'body', mesh: body, transform: place },
    ];

    try {

        const { distanceMm, overlap, pointA, pointB } = $$measure.between({ parts } as unknown as CompiledDesign, 'loose', 'body', undefined, maxMs);

        const at = (point: number[]) => '(' + point.map((value) => Number(value.toFixed(1))).join(', ') + ')';

        if (overlap) return ' (it reaches into the main body, but is not fused with it)';

        if (distanceMm <= 0.01) return ' (it only touches the main body at ' + at(pointB) + ')';

        return ' (' + Number(distanceMm.toFixed(2)) + ' mm of air between its ' + at(pointA) + ' and the main body at ' + at(pointB) + ')';
    } catch {

        // Too detailed to measure in time. The place alone still helps.
        return '';
    }
}

// Says where the loose solids are, in the millimetres of design.ts, because the name of
// the part alone does not tell a model which of its many shapes hangs in the air.
function whereabouts(mesh: MeshData, loose: Solid[], cavities: Solid[], end: number) {

    const mm = (value: number) => String(Number((value * 1000).toFixed(1)));

    // One mesh for all of them, because the search tree belongs to the mesh. The cavity of a loose solid is no part of the main body.
    const body = { vertices: mesh.vertices, triangles: facesOf(mesh, [...loose, ...cavities]) };

    const places = loose.slice(0, 3).map((solid) => {

        const left = Math.min(GAP_MS, end - performance.now());

        return (
            (['x', 'y', 'z'] as const).map((axis) => `${axis} ${mm(solid.min[axis])} to ${mm(solid.max[axis])}`).join(', ') +
            ' mm' +
            (left > 0 ? gapToBody(mesh, body, solid, left) : '')
        );
    });

    return `${loose.length} loose at ${places.join('; ')}${loose.length > places.length ? '; and more' : ''}`;
}

// Every hinge is compared with every triangle of its two parts, on the thread that answers everybody.
const MAX_MS = 2000;

/** For one loose solid. An ordinary part takes a few milliseconds. */
const GAP_MS = 200;

export function inspectDesign(design: CompiledDesign, maxMs = MAX_MS) {

    const end = performance.now() + maxMs;

    const parts = new Map(design.parts.map((part) => [part.id, part]));

    const warnings: string[] = [];

    const endpoints = new Set(design.joints.flatMap((j) => [j.partA, j.partB]));

    for (const part of design.parts) {

        const { loose, cavities } = endpoints.has(part.id) ? looseSolids(part.mesh) : { loose: [], cavities: [] };

        if (loose.length)
            warnings.push(`${part.id}: disconnected solids, ${whereabouts(part.mesh, loose, cavities, end)}. Fuse each of them to the rest of the part with positive overlap.`);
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

            if (!p.isRound || !q.isRound || p.exit === q.exit)
                warnings.push(
                    label +
                        'around the axis at the anchor, ' +
                        partA +
                        ' has ' +
                        found(p) +
                        ' and ' +
                        partB +
                        ' has ' +
                        found(q) +
                        '. It takes a solid pin on one part and a concentric through-bore on the other, with both anchors midway through the bore.',
                );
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
