import { $$stress } from '@repo/physics';
import {
    DesignFormatError,
    type DesignPreview,
    gradeFor,
    type Hold,
    type Joint,
    type Load,
    type MeshData,
    placePoint,
    type StressFace,
    type StressSetup,
    type StressTest,
    type Vector3,
} from '@repo/types';

type Model = Pick<DesignPreview, 'parts' | 'joints'>;

type ModelPart = Model['parts'][number];

const REQUIRED_SAFETY = 2;

/** Bumps, starts and stops push harder than the weight at rest. */
const BUMPS = 3;

/** Newtons of a firm push with one hand. A part that carries less than that is more likely to break when somebody grabs it. */
const HAND = 50;

const PUSH = 'Push of a hand';

const EARTH: Vector3 = { x: 0, y: -9.81, z: 0 };

const list = ({ x, y, z }: Vector3) => [x, y, z] as const;

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

const minus = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

const times = ({ x, y, z }: Vector3, by: number): Vector3 => ({ x: x * by, y: y * by, z: z * by });

const long = (a: Vector3) => Math.hypot(...list(a));

/** Digits worth showing in a field that people edit. */
const tidy = (value: number) => Number(value.toPrecision(3));

const tidyAll = ({ x, y, z }: Vector3): Vector3 => {

    // What is left of a rotation is not a real sideways push.
    const small = Math.hypot(x, y, z) * 1e-6;

    const [a, b, c] = [x, y, z].map((v) => (Math.abs(v) < small ? 0 : tidy(v)));

    return { x: a, y: b, z: c };
};

/** A direction of the world as the part sees it. */
function toPart({ transform }: ModelPart, direction: Vector3): Vector3 {

    const { x, y, z, w } = transform.rotation;

    return placePoint({ position: { x: 0, y: 0, z: 0 }, rotation: { x: -x, y: -y, z: -z, w } }, direction);
}

function toWorld({ transform }: ModelPart, direction: Vector3) {

    return placePoint({ position: { x: 0, y: 0, z: 0 }, rotation: transform.rotation }, direction);
}

/** Kilograms, from the volume that the surface closes in. */
function massOf({ mesh, material }: ModelPart) {

    const { vertices, triangles } = mesh;

    let volume = 0;

    for (const [i, j, k] of triangles) {

        const [a, b, c] = [vertices[i], vertices[j], vertices[k]];

        volume += (a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x)) / 6;
    }

    return Math.abs(volume) * material.density;
}

/** The part at the other end of a joint. */
const across = ({ partA, partB }: Joint, id: string) => (partA === id ? partB : partB === id ? partA : undefined);

/** How many joints away from the nearest of some parts every part is. Parts that are not joined to them are missing. */
function stepsFrom(starts: string[], joints: Joint[]) {

    const steps = new Map(starts.map((id) => [id, 0]));

    // The map grows while it is read, so the nearer parts come first.
    for (const [id, step] of steps) {

        for (const joint of joints) {

            const next = across(joint, id);

            if (next !== undefined && !steps.has(next)) steps.set(next, step + 1);
        }
    }

    return steps;
}

/** Parts that reach the ground, such as the wheels of a car. Empty when the machine is bolted down somewhere. */
function standingParts(machine: ModelPart[], pull: Vector3) {

    if (machine.some(({ motion }) => motion === 'fixed')) return new Set<string>();

    const depths = new Map(
        machine.map(({ id, mesh, transform }) => [id, mesh.vertices.reduce((most, vertex) => Math.max(most, dot(placePoint(transform, vertex), pull) / long(pull)), -Infinity)]),
    );

    const ground = Math.max(...depths.values());

    // Millimetres: wheels sink a little into the ground, and drawings are not exact.
    return new Set(machine.map(({ id }) => id).filter((id) => (ground - depths.get(id)!) * 1000 < 2));
}

/**
 * What everything else hangs on: the parts that stand still. A machine on several wheels or legs
 * has the part in the middle of them instead, however heavy the wheels are. Otherwise it is the heaviest part.
 */
function basesOf(machine: ModelPart[], joints: Joint[], standing: Set<string>, masses: Map<string, number>) {

    const fixed = machine.filter(({ motion }) => motion === 'fixed').map(({ id }) => id);

    if (fixed.length) return fixed;

    const ids = machine.map(({ id }) => id).sort((a, b) => masses.get(b)! - masses.get(a)!);

    const between = standing.size > 1 ? ids.filter((id) => !standing.has(id)) : [];

    if (!between.length) return ids.slice(0, 1);

    const ways = [...standing].map((id) => stepsFrom([id], joints));

    const far = (id: string) => ways.reduce((sum, steps) => sum + steps.get(id)!, 0);

    return [between.reduce((best, id) => (far(id) < far(best) ? id : best))];
}

/** Everything that hangs on the tested part through one neighbour. Whatever is as close to the base has a support of its own. */
function carriedBy(id: string, neighbour: string, joints: Joint[], steps: Map<string, number>) {

    const found = new Set([neighbour]);

    for (const part of found) {

        for (const joint of joints) {

            const next = across(joint, part);

            if (next !== undefined && steps.get(next)! > steps.get(id)!) found.add(next);
        }
    }

    return found;
}

/**
 * The face that a joint really touches: the wall of the hole for a hinge, the nearest face otherwise.
 * `ground` is a point where the part stands on the ground: a wheel is not held by its tread.
 */
function faceNear(mesh: MeshData, anchor: Vector3, axis: Vector3 | undefined, taken: Set<StressFace>, ground?: Vector3) {

    const fromAxis = (at: Vector3, line = axis!) => {

        const from = minus(at, anchor);

        return long(minus(from, times(line, dot(from, line))));
    };

    const isTread = ({ kind, axis: line, radiusMm }: StressFace) => Boolean(ground && kind === 'round' && line && radiusMm && fromAxis(ground, line) < radiusMm * 1.05);

    const faces = readFaces(mesh);

    const free = faces.filter((face) => !taken.has(face) && !isTread(face));

    const around = axis
        ? free.filter((face) => {

              if (!face.axis || !face.radiusMm || face.kind === 'curved' || Math.abs(dot(face.axis, axis)) < 0.99) return false;

              // The point of a round face lies on its wall, one radius away from the middle line.
              return Math.abs(fromAxis(face.at) - face.radiusMm) < Math.max(0.5, face.radiusMm * 0.25);
          })
        : [];

    // Nobody bolts a part down by its rounded edge.
    const firm = free.filter(({ kind, areaMm2 }) => kind !== 'curved' && areaMm2 >= faces[0].areaMm2 * 0.005);

    const pool = around.length ? around : firm.length ? firm : free;

    const distance = (face: StressFace) => {

        const from = minus(face.at, anchor);

        if (!face.normal) return long(from);

        const off = dot(from, face.normal);

        // The middle of a large face can be far away from an anchor that lies right on it, so it only
        // decides between equals. What the anchor lies in front of comes before what it lies beside:
        // a wheel holds the side of a car, not its top.
        return Math.abs(off) + 2 * besides(mesh, minus(anchor, times(face.normal, -off)), face.normal) + 0.001 * long(from);
    };

    return pool.reduce<StressFace | undefined>((best, face) => (!best || distance(face) < distance(best) ? face : best), undefined);
}

const facesOf = new WeakMap<MeshData, StressFace[]>();

/** Faces of a part, largest first. */
export function readFaces(mesh: MeshData) {

    const known = facesOf.get(mesh);

    if (known) return known;

    const faces = $$stress.faces(mesh).sort((a, b) => b.areaMm2 - a.areaMm2);

    facesOf.set(mesh, faces);

    return faces;
}

/** The flat face that looks along a direction, as far that way as possible. Small ledges do not count. */
function faceToward(faces: StressFace[], way: Vector3, taken: Set<StressFace>) {

    const flat = faces.filter((face) => face.normal && !taken.has(face) && dot(face.normal, way) > 0.9);

    const most = Math.max(0, ...flat.map((face) => face.areaMm2));

    return flat.filter((face) => face.areaMm2 >= most * 0.2).sort((a, b) => dot(b.at, way) - dot(a.at, way))[0];
}

const show = (mass: number) => (mass >= 1 ? tidy(mass) + ' kg' : tidy(mass * 1000) + ' g');

/** The middle of a flat face that another part stands on, when it covers only a piece of that face. */
function footOn(part: ModelPart, face: StressFace, other: ModelPart) {

    const { normal } = face;

    if (!normal) return undefined;

    const { x, y, z, w } = part.transform.rotation;

    const back = { position: { x: 0, y: 0, z: 0 }, rotation: { x: -x, y: -y, z: -z, w } };

    const touching = other.mesh.vertices
        .map((vertex) => times(placePoint(back, minus(placePoint(other.transform, vertex), part.transform.position)), 1000))
        .filter((at) => Math.abs(dot(minus(at, face.at), normal)) < 0.5);

    if (touching.length < 3) return undefined;

    const ends = (['x', 'y', 'z'] as const).map((key) => touching.reduce(([low, high], at) => [Math.min(low, at[key]), Math.max(high, at[key])], [Infinity, -Infinity]));

    const [a, b, c] = ends.map(([low, high]) => (low + high) / 2);

    const middle = { x: a, y: b, z: c };

    const at = minus(middle, times(normal, dot(minus(middle, face.at), normal)));

    // As wide as a round foot of that size, or as the shorter side of a long one.
    const sides = ends.map(([low, high]) => high - low).sort((one, two) => two - one);

    const radiusMm = tidy(sides[1] / 2);

    if (radiusMm < 0.5 || sides[0] * sides[1] > face.areaMm2 * 0.5 || besides(part.mesh, at, normal) > 0) return undefined;

    return { at, radiusMm };
}

/** How far a point in the plane of a flat face lies beside its material: 0 on it, and more over a hole or past the edge. */
function besides({ vertices, triangles }: MeshData, at: Vector3, normal: Vector3) {

    let nearest = Infinity;

    for (const corners of triangles) {

        const gaps = corners.map((i) => minus(times(vertices[i], 1000), at));

        if (gaps.some((gap) => Math.abs(dot(gap, normal)) > 0.05)) continue;

        const sides = gaps.map((a, i) => {

            const b = gaps[(i + 1) % 3];

            const along = minus(b, a);

            const share = Math.min(1, Math.max(0, -dot(a, along) / (dot(along, along) || 1)));

            return {
                turn: dot({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }, normal),
                far: long({ x: a.x + along.x * share, y: a.y + along.y * share, z: a.z + along.z * share }),
            };
        });

        if (sides.every(({ turn }) => turn >= -1e-6) || sides.every(({ turn }) => turn <= 1e-6)) return 0;

        nearest = Math.min(nearest, ...sides.map(({ far }) => far));
    }

    return nearest;
}

/** Where a part without a flat underside stands: on the flat face that is farthest from what it carries. */
function standingFace(faces: StressFace[], near: { anchor: Vector3 }[]) {

    const flat = faces.filter(({ kind }) => kind === 'flat');

    const room = (face: StressFace) => Math.min(...near.map(({ anchor }) => long(minus(face.at, anchor))));

    return flat.reduce((best, face) => (room(face) > room(best) ? face : best), flat[0] ?? faces[0]);
}

/**
 * Somebody leans on the part or bumps into it: a push at the far end, across the way to it, because
 * that bends the part the most. A part that carries more than that has a load to worry about already.
 */
function pushOfHand(faces: StressFace[], start: Vector3, loads: StressSetup['loads'], down: Vector3, taken: Set<StressFace>) {

    const carried = loads.reduce((sum, load) => sum + ('force' in load ? long(load.force) : 0), 0);

    if (carried >= HAND) return undefined;

    const far = faces
        .filter((face) => !taken.has(face) && face.areaMm2 >= faces[0].areaMm2 * 0.02)
        .reduce<StressFace | undefined>((best, face) => (!best || long(minus(face.at, start)) > long(minus(best.at, start)) ? face : best), undefined);

    // Where something hangs on the part, it is grabbed there.
    const at = loads.reduce<Vector3 | undefined>((best, { on: [on] }) => (!best || long(minus(on, start)) > long(minus(best, start)) ? on : best), undefined) ?? far?.at;

    if (!at) return undefined;

    const reach = minus(at, start);

    const rise = Math.abs(dot(reach, down)) / (long(reach) || 1);

    // Something that lies or sticks out is pushed down. Something that stands is pushed over, across its thinner side.
    if (rise < 0.7) return { at, force: times(down, HAND) };

    return { at, force: times(sidewaysOf(faces, down), HAND) };
}

/** The middle of what touches the ground, and how long and wide that is. */
function contactOf({ mesh }: ModelPart, down: Vector3) {

    const points = mesh.vertices.map((vertex) => times(vertex, 1000));

    const deepest = points.reduce((most, at) => Math.max(most, dot(at, down)), -Infinity);

    const lowest = points.filter((at) => deepest - dot(at, down) < 0.5);

    const ends = (['x', 'y', 'z'] as const).map((key) => lowest.reduce(([low, high], at) => [Math.min(low, at[key]), Math.max(high, at[key])], [Infinity, -Infinity]));

    const [x, y, z] = ends.map(([low, high]) => (low + high) / 2);

    const [length, width] = ends.map(([low, high]) => high - low).sort((a, b) => b - a);

    return { at: { x, y, z }, length, width };
}

/** The ground under a wheel or a foot pushes back. */
function pushOfGround({ at, length, width }: ReturnType<typeof contactOf>, faces: StressFace[], down: Vector3, force: Vector3, taken: Set<StressFace>) {

    const push = { label: 'Push of the ground', force };

    const sole = width > 4 ? faceToward(faces, down, taken) : undefined;

    // A tyre touches the ground along a line, and only the middle of it for sure.
    return sole
        ? { ...push, kind: 'force' as const, on: [sole.at] }
        : { ...push, kind: 'spot' as const, on: [at], radiusMm: tidy(Math.min(10, Math.max(2, length / 4, width / 2))) };
}

/** How far the faces reach along a direction. */
function reachAlong(faces: StressFace[], axis: Vector3) {

    const along = faces.map(({ at }) => dot(at, axis));

    return Math.max(...along) - Math.min(...along);
}

/**
 * The two ends of a thin plate that lies on its broad side. Held all over, nothing could ever bend it.
 * It hardly ever touches what is below it everywhere, so its ends are the careful guess.
 */
function endsOf(faces: StressFace[], broad: StressFace, loaded: Set<StressFace>) {

    if (!broad.normal) return undefined;

    const { normal } = broad;

    const thick = reachAlong(faces, normal);

    const sides = faces.filter((face) => face.normal && Math.abs(dot(face.normal, normal)) < 0.05);

    // An end that something hangs on cannot be held as well.
    const isFree = (face: StressFace) => !loaded.has(face) && face.areaMm2 > 0.004 * broad.areaMm2;

    let longest = 0,
        reach = -1;

    let ends: [StressFace, StressFace] | undefined;

    // A heat sink has millions of such pairs, far too many to keep.
    sides.forEach((a, i) => {

        const { x, y, z } = a.normal!;

        const from = dot(a.at, a.normal!),
            isEnd = isFree(a);

        for (let j = i + 1; j < sides.length; j++) {

            const { normal: other, at } = sides[j];

            if (x * other!.x + y * other!.y + z * other!.z >= -0.98) continue;

            const apart = Math.abs(from - (x * at.x + y * at.y + z * at.z));

            longest = Math.max(longest, apart);

            if (apart <= reach || !isEnd || !isFree(sides[j])) continue;
            reach = apart;
            ends = [a, sides[j]];
        }
    });

    return broad.areaMm2 < 8 * thick * longest ? undefined : ends;
}

/** The level direction along which the part is thinnest. */
function sidewaysOf(faces: StressFace[], down: Vector3) {

    const axes: Vector3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 }]; // prettier-ignore

    const level = axes.map((axis) => minus(axis, times(down, dot(axis, down)))).filter((axis) => long(axis) > 0.6);

    const thin = level.reduce((best, axis) => (reachAlong(faces, axis) < reachAlong(faces, best) * 0.95 ? axis : best));

    return times(thin, 1 / long(thin));
}

/**
 * A first test for a part, from how it is joined to the others: held where it hangs on the machine,
 * loaded where the rest hangs on it, with the push of a hand on top. A part on its own stands on its bottom.
 */
export function suggestStress(model: Model, partId: string, gravity = EARTH): StressSetup {

    const { parts, joints = [] } = model;

    const part = parts.find(({ id }) => id === partId);

    if (!part) throw new DesignFormatError('Unknown part ' + partId + '. The design has ' + parts.map(({ id }) => id).join(', ') + '.');

    const faces = readFaces(part.mesh);

    // Held by its only face, a ball cannot be pushed any more, and the answer would mean nothing.
    if (faces.length < 2) throw new DesignFormatError(part.name + ' has a single surface, so nothing is left to push on once it is held. It cannot be stress tested.');

    const inReach = stepsFrom([partId], joints);

    // The part and everything that is joined to it, directly or not.
    const machine = parts.filter(({ id }) => inReach.has(id));

    const masses = new Map(machine.map((one) => [one.id, massOf(one)]));

    const massOfAll = (ids: Iterable<string>) => [...ids].reduce((sum, id) => sum + masses.get(id)!, 0);

    // Without gravity the parts still have to be held and handled.
    const pull = long(gravity) > 0.01 ? gravity : EARTH;

    const down = toPart(part, times(pull, 1 / long(pull)));

    const standing = standingParts(machine, pull);

    const steps = stepsFrom(basesOf(machine, joints, standing, masses), joints);

    const own = steps.get(partId)!;

    const contact = standing.has(partId) ? contactOf(part, down) : undefined;

    // Every wheel or foot carries its share of the whole machine, and somebody may lean on it as well.
    const groundPush = (feet: number) => tidyAll(times(down, -((massOfAll(masses.keys()) * long(pull) * BUMPS * feet) / standing.size + HAND)));

    const taken = new Set<StressFace>();

    const holds: StressSetup['holds'] = [],
        loads: StressSetup['loads'] = [];

    const near = joints
        .filter(({ partA, partB }) => partA === partId || partB === partId)
        .map((joint) => {

            const isA = joint.partA === partId;

            const other = isA ? joint.partB : joint.partA;

            const world =
                joint.type === 'fixed'
                    ? undefined
                    : toWorld(
                          parts.find(({ id }) => id === joint.partA)!,
                          joint.axis,
                      );

            const theirs = steps.get(other)!;

            const group = theirs > own ? carriedBy(partId, other, joints, steps) : new Set<string>();

            return {
                joint,
                other,
                group,
                feet: [...group].filter((id) => standing.has(id)).length,
                // Of two parts that are both bolted down, the heavier one holds the other.
                isHeavier: theirs === 0 && own === 0 && masses.get(other)! > masses.get(partId)!,
                isCloser: theirs < own,
                anchor: times((isA ? joint.frameA : joint.frameB).position, 1000),
                axis: world && toPart(part, world),
            };
        });

    const nameOf = (id: string) => parts.find((one) => one.id === id)!.name;

    // The base stands on its wheels or legs. Everything else hangs on what is closer to the base.
    const supports = near.filter(({ feet, isHeavier, isCloser }) => isCloser || isHeavier || (own === 0 && !contact && feet > 0));

    const held = new Map<StressFace, Set<string>>();

    for (const { other, anchor, axis } of supports) {

        // Four legs under a plate hold it by one face, and not by its rim and its top as well.
        const face = faceNear(part.mesh, anchor, axis, taken, contact?.at);

        if (face) held.set(face, (held.get(face) ?? new Set()).add(other));
    }

    for (const [face, others] of [...held].slice(0, 6)) {

        const [first] = others;

        taken.add(face);
        holds.push({
            id: 'hold-' + (holds.length + 1),
            label: 'Held by ' + nameOf(first).slice(0, 36) + (others.size > 1 ? ' and ' + (others.size - 1) + ' more' : ''),
            on: [face.at],
            kind: 'fixed',
        });
    }

    const isHeld = holds.length > 0;

    if (!isHeld) {

        const face = faceToward(faces, down, taken) ?? standingFace(faces, near);

        taken.add(face);
        holds.push({ id: 'hold-1', label: 'Stands here', on: [face.at], kind: 'fixed' });
    }

    const loaded = new Set<StressFace>();

    for (const one of near) {

        const { joint, other, group, feet, anchor, axis } = one;

        // What is neither closer to the base nor hangs on this part has a support of its own.
        if (supports.includes(one) || !group.size || loads.length > 9) continue;

        const face = faceNear(part.mesh, anchor, axis, taken);

        if (!face) continue;
        loaded.add(face);

        // A door on two hinges hangs half on each of them.
        const joined = joints.filter(({ partA, partB }) => group.has(partA) !== group.has(partB)).length;

        const mass = massOfAll(group) / joined;

        const force = mass * long(pull) * BUMPS;

        const what = nameOf(other).slice(0, 24) + (group.size > 1 ? ' and ' + (group.size - 1) + ' more' : '');

        if (feet && !contact) {

            loads.push({ id: 'load-' + (loads.length + 1), label: ('Push of the ground on ' + what).slice(0, 60), on: [face.at], kind: 'force', force: groundPush(feet / joined) });
        } else if (force > 1e-4) {

            const foot = footOn(
                part,
                face,
                parts.find(({ id }) => id === other)!,
            );

            const weight = {
                id: 'load-' + (loads.length + 1),
                label: ((joined > 1 ? 'Share of ' : 'Weight of ') + what + ', ' + show(mass) + ' × ' + BUMPS).slice(0, 60),
                force: tidyAll(times(down, force)),
            };

            loads.push(foot ? { ...weight, kind: 'spot', on: [foot.at], radiusMm: foot.radiusMm } : { ...weight, kind: 'force', on: [face.at] });
        }

        if (joint.type === 'revolute' && joint.motor && axis)
            loads.push({
                id: 'load-' + (loads.length + 1),
                label: ('Motor of ' + nameOf(other)).slice(0, 60),
                on: [face.at],
                kind: 'torque',
                torque: tidyAll(times(axis, joint.motor.maxTorque)),
            });
    }

    // A wheel is held at its axle, and the ground pushes against it from below.
    const isLeg = isHeld && contact;

    if (isLeg) loads.push({ id: 'load-' + (loads.length + 1), ...pushOfGround(contact, faces, down, groundPush(1), taken) });

    const push = isLeg ? undefined : pushOfHand(faces, holds[0].on[0], loads, down, taken);

    if (push) loads.push({ id: 'load-' + (loads.length + 1), label: PUSH, on: [push.at], kind: 'force', force: tidyAll(push.force) });

    const ends =
        !isLeg &&
        (supports.length > 0 || !near.length) &&
        holds.length === 1 &&
        endsOf(
            faces,
            faces.find(({ at }) => at === holds[0].on[0])!,
            loaded,
        );

    const middle = ends && faces.filter(({ normal }) => normal && Math.abs(dot(normal, down)) > 0.9 && dot(normal, down) < 0).sort((a, b) => b.areaMm2 - a.areaMm2)[0];

    if (ends && middle) {

        holds.splice(0, 1, ...ends.map((face, i) => ({ id: 'hold-' + (i + 1), label: 'Held at ' + (i ? 'the other end' : 'one end'), on: [face.at], kind: 'fixed' as const })));

        const last = loads.findIndex(({ label }) => label === PUSH);

        const spot = { label: PUSH, on: [middle.at], kind: 'spot' as const, force: tidyAll(times(down, HAND)), radiusMm: tidy(Math.min(20, Math.sqrt(middle.areaMm2) / 6)) };

        loads.splice(last < 0 ? loads.length : last, 1, { id: 'load-' + (last < 0 ? loads.length + 1 : last + 1), ...spot });
    }

    // The grade follows from the material and is not written down here, or a new material would still be tested as the old one.
    return {
        name: 'Everyday load',
        partId,
        requiredSafety: REQUIRED_SAFETY,
        holds,
        loads,
        gravity: tidyAll(times(down, long(pull))),
        needsGrade: !gradeFor(part.material.name),
    };
}

/** Millimetres. A mesh cuts every curve a little, so a point this close is on the part. */
const ON_PART = 0.2;

/** A test has room for this many. */
const MOST_HOLDS = 12;

const spot = ({ x, y, z }: Vector3) => '(' + [x, y, z].map((value) => Number(value.toFixed(1)) + 0).join(', ') + ')';

/** Puts points that miss the part a little on the face they were meant for, and says so. The others stay for the test to refuse. */
export function settlePoints({ mesh }: ModelPart, test: StressTest): { test: StressTest; notes: string[] } {

    const spots = $$stress.locate(
        mesh,
        [...test.holds, ...test.loads].flatMap(({ on }) => on),
    );

    const notes: string[] = [];

    const settle = <T extends Hold | Load>(place: T, name: string): T => ({
        ...place,
        on: place.on.map((from) => {

            const { at, distanceMm, name: face } = spots.shift()!;

            if (!at || distanceMm <= ON_PART) return from;
            notes.push(name + ' points at ' + spot(from) + ', ' + distanceMm + ' mm off the part. It was moved to its ' + face + ' at ' + spot(at) + '.');

            return at;
        }),
    });

    const nameOf = ({ label }: Hold | Load, word: string, i: number) => (label ? '“' + label + '”' : word + ' ' + (i + 1));

    // The spots come in this order.
    const holds = test.holds.map((hold, i) => settle(hold, nameOf(hold, 'Hold', i)));

    const loads = test.loads.map((load, i) => settle(load, nameOf(load, 'Load', i)));

    return { test: { ...test, holds, loads }, notes };
}

/**
 * The same test with the part held firmly where the suggested setup holds it. A hold that the test already has there
 * is enough: every further support would only make the part look stronger. For the same reason there is no answer when
 * loads act on all of these faces.
 */
export function holdFirmly({ mesh }: ModelPart, test: StressTest, suggested: Hold[]): { test: StressTest; note: string } | undefined {

    const spots = $$stress.locate(
        mesh,
        [...test.loads, ...test.holds, ...suggested].flatMap(({ on }) => on),
    );

    const facesUnder = <T extends Hold | Load>(places: T[]) => places.map((place) => ({ place, faces: spots.splice(0, place.on.length).map(({ face }) => face) }));

    const loaded = new Set(facesUnder(test.loads).flatMap(({ faces }) => faces));

    const isFree = ({ faces }: { faces: number[] }) => !faces.some((face) => loaded.has(face));

    const own = facesUnder(test.holds);

    const wanted = facesUnder(suggested).filter(isFree);

    const overlap = (a: { faces: number[] }, b: { faces: number[] }) => a.faces.some((face) => b.faces.includes(face));

    const known = own.filter((hold) => wanted.some((other) => overlap(hold, other)));

    const added = known.length ? [] : wanted.slice(0, MOST_HOLDS - own.length).map(({ place }, i) => ({ ...place, id: 'added-' + (i + 1) }));

    if (!known.length && !added.length) return undefined;

    const names = (holds: Hold[]) => holds.map(({ label }) => (label ? '“' + label + '”' : 'the hold')).join(', ');

    const bolted = known.map(({ place }) => place);

    return {
        test: { ...test, holds: [...test.holds.map((hold) => (bolted.includes(hold) ? { ...hold, kind: 'fixed' as const } : hold)), ...added] },
        note: bolted.length ? names(bolted) + (bolted.length > 1 ? ' count' : ' counts') + ' as bolted.' : names(added) + (added.length > 1 ? ' were' : ' was') + ' added.',
    };
}
