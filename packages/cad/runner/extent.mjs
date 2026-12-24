// How far a solid really reaches. The corners of a mesh lie on the solid, but a round shape bulges out
// between them, so a 60 mm disc measures 59.94 mm. The mesh still shows where to look: from its outermost
// corners this follows the exact edges and faces to the top. Every result is therefore a point of the solid.
//
// The kernel's own shortcuts are not safe here. Its bounding box can be centimetres too large for a cut
// dome that is turned, and its distance to a plane outside the solid can miss the nearest face.

// A step that changes the height by less than this (mm) has arrived.
const FLAT = 1e-7;

const MOVES = {
    1: [[1], [-1]],
    2: [-1, 0, 1].flatMap((u) => [-1, 0, 1].map((v) => [u, v])).filter(([u, v]) => u || v),
};

/** Walks uphill in ever smaller steps, from the whole stride down. Returns the highest place and its height. */
function climb({ limit, stride }, height, start, length) {
    let at = limit(start);
    let top = height(at);
    for (let round = 0; round < 80; round++) {
        const step = stride(at, length);
        let next;
        let change = 0;
        for (const move of MOVES[at.length]) {
            const place = limit(at.map((value, i) => value + move[i] * step[i]));
            const value = height(place);
            change = Math.max(change, Math.abs(value - top));
            if (value > (next?.value ?? top)) next = { place, value };
        }
        if (next) [at, top] = [next.place, next.value];
        else if (change < FLAT && round) break;
        else length /= 2;
    }
    return { at, top };
}

/** Whether a place on a face lies in one of its triangles, so inside the face and not in a hole or beyond a cut. */
function inside([u, v], { uv, triangles }) {
    const side = (a, b) => (b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]);
    return triangles.some(([i, j, k]) => {
        const p = side(uv[i], uv[j]);
        const q = side(uv[j], uv[k]);
        const r = side(uv[k], uv[i]);
        const slack = 1e-9 * Math.max(Math.abs(p), Math.abs(q), Math.abs(r));
        return Math.min(p, q, r) >= -slack || Math.max(p, q, r) <= slack;
    });
}

/** The corners of a face without a higher neighbour, each with its highest one. Several, because bulges can be almost equally high. */
function summits({ same, triangles }, height, enough) {
    const heights = same.map((_, i) => height(i));
    const noise = 1e-6 * Math.abs(enough);
    const beaten = new Set();
    const highest = new Map();
    for (const triangle of triangles)
        for (const i of triangle)
            for (const j of triangle) {
                const [a, b] = [same[i], same[j]];
                if (a === b) continue;
                // On a level ring only one corner stays.
                if (heights[b] > heights[a] + noise || (heights[b] > heights[a] - noise && b < a)) beaten.add(a);
                if (!(heights[b] <= heights[highest.get(a)])) highest.set(a, b);
            }
    // On a ring that leans by next to nothing each corner can beat the next one all the way around, so the highest always counts.
    let peak;
    for (const a of highest.keys()) if (peak === undefined || heights[a] > heights[peak]) peak = a;
    return [...highest].filter(([a]) => heights[a] >= enough && (a === peak || !beaten.has(a)));
}

/** Keeps a parameter on its curve or face. A closed one goes on where it began. */
function range(first, last, closed) {
    const span = last - first;
    return (value) => {
        if (value >= first && value <= last) return value;
        return closed ? first + ((((value - first) % span) + span) % span) : Math.min(last, Math.max(first, value));
    };
}

/**
 * Measures a meshed solid. The result takes a rotation as a unit quaternion and returns the corners { min, max }
 * of the box around the turned solid, in millimetres from its origin and to a millionth of a millimetre.
 */
export function measureExtent(oc, shape, { vertices, triangles, faceGroups }, tolerance) {
    const { TopAbs_FACE, TopAbs_EDGE, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
    // The mesh lists the faces in this order, each with its own corners.
    const faces = [];
    let offset = 0;
    for (const explorer = new oc.TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SHAPE); explorer.More(); explorer.Next()) {
        const face = oc.TopoDS.Face(explorer.Current());
        // The kernel writes into it where this face lies. The ends of an extrusion lie elsewhere than its sides.
        const location = new oc.TopLoc_Location();
        const mesh = oc.BRep_Tool.Triangulation(face, location, 0);
        const count = mesh?.NbNodes() ?? 0;
        faces.push({ face, mesh, location, offset, count, group: faceGroups[faces.length] });
        offset += count;
    }
    if (faces.length !== faceGroups.length || offset * 3 !== vertices.length) throw new Error('The mesh does not match its solid');

    const size = vertices.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

    /** The exact edges and surface of a face. Only faces on the outside are ever read. */
    function read(entry) {
        if (entry.edges) return entry;
        const { face, mesh, location, count, group } = entry;
        entry.edges = [];
        for (const explorer = new oc.TopExp_Explorer(face, TopAbs_EDGE, TopAbs_SHAPE); explorer.More(); explorer.Next()) {
            const edge = oc.TopoDS.Edge(explorer.Current());
            if (oc.BRep_Tool.Degenerated(edge)) continue;
            const polygon = oc.BRep_Tool.PolygonOnTriangulation(edge, mesh, location);
            if (!polygon?.HasParameters()) continue;
            const curve = new oc.BRepAdaptor_Curve(edge);
            const t = range(curve.FirstParameter(), curve.LastParameter(), curve.IsClosed());
            entry.edges.push({
                point: ([at]) => curve.EvalD0(at),
                limit: ([at]) => [t(at)],
                stride: (_, length) => [length],
                straight: curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line,
                nodes: Array.from({ length: polygon.NbNodes() }, (_, i) => ({ index: polygon.Node(i + 1) - 1, at: polygon.Parameter(i + 1) })),
            });
        }
        const surface = new oc.BRepAdaptor_Surface(face);
        const { GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_SurfaceOfExtrusion } = oc.GeomAbs_SurfaceType;
        // Straight lines cover these from edge to edge, so nothing between the edges reaches further.
        if ([GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_SurfaceOfExtrusion].includes(surface.GetType())) return entry;
        const u = range(surface.FirstUParameter(), surface.LastUParameter(), surface.IsUClosed());
        const v = range(surface.FirstVParameter(), surface.LastVParameter(), surface.IsVClosed());
        // The pole of a sphere and the seam of a closed face have several corners in one place.
        const places = new Map();
        const same = Array.from({ length: count }, (_, i) => {
            const key = [0, 1, 2].map((axis) => vertices[(entry.offset + i) * 3 + axis].toFixed(4)).join();
            if (!places.has(key)) places.set(key, i);
            return places.get(key);
        });
        entry.surface = {
            same,
            point: (at) => surface.EvalD0(...at),
            limit: ([a, b]) => [u(a), v(b)],
            // Millimetres in both directions. At the pole of a sphere the first one stands still, so there a third of
            // the way around has to do, which always leaves one step that leads up.
            stride: (at, length) => {
                const { Point, D1U, D1V } = surface.EvalD1(...at);
                const steps = [
                    Math.min(length / D1U.Magnitude(), (surface.LastUParameter() - surface.FirstUParameter()) / 3),
                    Math.min(length / D1V.Magnitude(), (surface.LastVParameter() - surface.FirstVParameter()) / 3),
                ];
                for (const vector of [Point, D1U, D1V]) vector.delete();
                return steps;
            },
            uv: Array.from({ length: count }, (_, i) => {
                const node = mesh.UVNode(i + 1);
                return [node.X(), node.Y()];
            }),
            triangles: Array.from({ length: group.count / 3 }, (_, i) => [0, 1, 2].map((k) => triangles[group.start + i * 3 + k] - entry.offset)),
        };
        return entry;
    }

    /** The distance from the origin to the outermost point in a direction. */
    function reach([x, y, z]) {
        const corner = (index) => vertices[index * 3] * x + vertices[index * 3 + 1] * y + vertices[index * 3 + 2] * z;
        const height = (source) => (at) => {
            const point = source.point(at);
            const value = point.X() * x + point.Y() * y + point.Z() * z;
            point.delete();
            return value;
        };
        const tops = faces.map((entry) => {
            let top = -Infinity;
            for (let i = entry.offset; i < entry.offset + entry.count; i++) top = Math.max(top, corner(i));
            return top;
        });
        const rough = tops.reduce((a, b) => Math.max(a, b), -Infinity);
        // A lower corner cannot belong to the outermost bulge, which is flatter than the tolerance of the mesh.
        const enough = rough - 2 * tolerance;
        let best = -Infinity;
        for (const [i, entry] of faces.entries()) {
            if (tops[i] < enough) continue;
            const { edges, surface, offset } = read(entry);
            for (const edge of edges) {
                const { nodes, straight } = edge;
                const heights = nodes.map(({ index }) => corner(offset + index));
                for (const [k, { at }] of nodes.entries()) {
                    if (heights[k] < enough || heights[k] <= heights[k - 1] || heights[k] < heights[k + 1]) continue;
                    const gap = Math.max(...[nodes[k - 1], nodes[k + 1]].map((next) => (next ? Math.abs(next.at - at) : 0)));
                    best = Math.max(best, straight ? height(edge)([at]) : climb(edge, height(edge), [at], gap).top);
                }
            }
            if (!surface) continue;
            for (const [k, next] of summits(surface, (index) => corner(offset + index), enough)) {
                const gap = Math.hypot(...[0, 1, 2].map((axis) => vertices[(offset + k) * 3 + axis] - vertices[(offset + next) * 3 + axis]));
                const { at, top } = climb(surface, height(surface), surface.uv[k], gap);
                // Beyond the end of a cut face the surface goes on, but the solid does not. Its edges have the answer then.
                if (top > best && inside(at, surface)) best = top;
            }
        }
        // The corners of the mesh are rounded to seven digits, so they only count where they say clearly more.
        return rough - best > 1e-6 * size ? rough : best;
    }

    const known = new Map();
    function distance(direction) {
        const key = direction.map((value) => value.toFixed(12)).join();
        if (!known.has(key)) known.set(key, reach(direction));
        return known.get(key);
    }
    const farthest = (axes, sign) => {
        const [x, y, z] = axes.map((axis) => Math.round(sign * distance(axis.map((value) => sign * value)) * 1e6) / 1e6 + 0);
        return { x, y, z };
    };

    return (rotation) => {
        // A rotation of six decimals is a little too long, which would stretch a long part.
        const length = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w);
        const [x, y, z, w] = [rotation.x, rotation.y, rotation.z, rotation.w].map((value) => value / length);
        // The axes of the world as the solid sees them.
        const axes = [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ];
        return { min: farthest(axes, -1), max: farthest(axes, 1) };
    };
}
