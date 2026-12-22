import type { StressTest, Vector3 } from '@repo/types';
import { describeFace, moveAt, nearestSpot, spreadSpots, unit, type FaceShape, type Placing, type Skin, type Spot, type StressMark } from '@/entities/stress';

/** Shape of a pad: a hold that is bolted down, one that slides and one that only rests. */
const kinds = { fixed: 0, slides: 1, rests: 2 };

/** One drawn sign. Places are in metres in the part's own frame, sizes in pixels of the screen. */
export interface Glyph {
    /** ID of its mark. */
    mark: string;
    shape: 'arrow' | 'ring' | 'pad';
    tone: 'load' | 'hold';
    at: Vector3;
    /** How far the part moves there, as calculated. */
    move: Vector3;
    /** Where an arrow points, what a ring turns around, or where a pad looks. */
    way: Vector3;
    /** Away from the surface. */
    out: Vector3;
    /** Of an arrow, or the smallest radius of a ring. */
    length: number;
    width: number;
    /** Where an arrow starts, in its own lengths: -1 ends it at the place, 0 starts it there. */
    from: number;
    /** Off the surface. */
    lift: number;
    /** To the side, when several arrows push at one place. */
    aside: number;
    /** A pad or a ring on a hole sits at the end that faces the viewer, this far from the middle. */
    reach: number;
    /** Smallest radius of a ring or a pad in metres. */
    radius: number;
    kind: number;
    alpha: number;
    /** How well it shows through the part, from 0 to 1. */
    clear: number;
}

const none: Vector3 = { x: 0, y: 0, z: 0 };

const base = { move: none, out: none, length: 0, width: 1, from: 0, lift: 0, aside: 0, reach: 0, radius: 0, kind: 0, alpha: 1, clear: 0.45 };

/** Pixels: the shortest and the longest arrow, and what separates two on one place. */
const arrows = { least: 40, most: 78, apart: 15, field: 25 };

const RING = 21;

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

const size = (a: Vector3) => Math.hypot(a.x, a.y, a.z);

const metres = ({ x, y, z }: Vector3): Vector3 => ({ x: x / 1000, y: y / 1000, z: z / 1000 });

interface Surface {
    skin: Skin;
    /** How far its points move, three numbers each; missing until the part was calculated. */
    move?: ArrayLike<number>;
}

/** Looks at faces once per surface: many marks stand on the same ones. */
export function readFaces({ skin, move }: Surface) {

    const known = new Map<number, FaceShape & { move: Vector3 }>();

    return (face: number) => {

        const seen = known.get(face);

        if (seen) return seen;

        let sum = none,
            count = 0;

        if (move)
            for (let t = 0; t < skin.faces.length; t++) {

                if (skin.faces[t] !== face) continue;

                const { x, y, z } = moveAt(skin, { triangle: t, shares: [1 / 3, 1 / 3, 1 / 3] }, move);

                sum = { x: sum.x + x, y: sum.y + y, z: sum.z + z };
                count++;
            }

        const described = { ...describeFace(skin, face), move: count ? { x: sum.x / count, y: sum.y / count, z: sum.z / count } : none };

        known.set(face, described);

        return described;
    };
}

export type FaceReader = ReturnType<typeof readFaces>;

/** Whether a round face is the inside of a hole: its surface looks at its own axis. */
const isHole = ({ axis, center }: FaceShape, { at, normal }: Spot) => Boolean(axis) && dot(normal, { x: at.x - center.x, y: at.y - center.y, z: at.z - center.z }) < 0;

/** The pad of a hold: on the face itself, or over the end of a hole, which hides its inside. */
export function padOn(mark: string, kind: keyof typeof kinds, spot: Spot, face: ReturnType<FaceReader>, move: Vector3): Glyph {

    const pad = { ...base, mark, shape: 'pad' as const, tone: 'hold' as const, kind: kinds[kind], clear: 0.6 };

    if (face.axis && isHole(face, spot)) return { ...pad, at: face.center, move: face.move, way: face.axis, reach: face.half, radius: face.radius };

    return { ...pad, at: spot.at, move, way: face.normal ?? spot.normal, out: face.normal ?? spot.normal };
}

/** An arrow that pushes into the surface comes from outside; one that pulls starts at the surface. */
export function arrowOn(mark: string, force: Vector3, spot: Spot, length: number, move: Vector3): Glyph {

    const way = unit(force);

    const into = dot(way, spot.normal);

    return {
        ...base,
        mark,
        shape: 'arrow',
        tone: 'load',
        at: spot.at,
        move,
        way,
        out: spot.normal,
        length,
        from: into > 0.15 ? 0 : -1,
        // One that runs along the surface would be half inside it.
        lift: Math.abs(into) < 0.4 ? 7 : 1.5,
    };
}

export interface Placed {
    glyphs: Glyph[];
    /** Numbers of the faces that every mark stands on. */
    faces: Map<string, number[]>;
}

/** The signs for all marks of a test, on the surface that is drawn. */
export function placeMarks(marks: readonly StressMark[], surface: Surface, read: FaceReader, { loads, gravity }: Pick<StressTest, 'loads' | 'gravity'>): Placed {

    const { skin, move } = surface;

    const strongest = { force: 0, torque: 0 };

    const isTorque = ({ kind }: StressMark) => kind === 'torque';

    for (const mark of marks) if (mark.push) strongest[isTorque(mark) ? 'torque' : 'force'] = Math.max(strongest[isTorque(mark) ? 'torque' : 'force'], size(mark.push));

    const glyphs: Glyph[] = [];

    const faces = new Map<string, number[]>();

    for (const mark of marks) {

        const own: number[] = [];

        for (const point of mark.all) {

            const spot = nearestSpot(skin, metres(point));

            if (!spot) continue;

            const number = skin.faces[spot.triangle];

            const face = read(number);

            const moved = move ? moveAt(skin, spot, move) : none;

            const again = own.includes(number);

            own.push(number);

            if (mark.type === 'hold') glyphs.push(padOn(mark.id, mark.kind as keyof typeof kinds, spot, face, moved));
            else if (mark.kind === 'pressure') {

                // Two points on one face still press on it once.
                if (again) continue;

                const pulls = loads.some((load) => load.id === mark.id && load.kind === 'pressure' && load.pressureMPa < 0);

                for (const one of spreadSpots(skin, number, 9)) {

                    const { x, y, z } = one.normal;

                    glyphs.push({
                        ...arrowOn(mark.id, pulls ? one.normal : { x: -x, y: -y, z: -z }, one, arrows.field, move ? moveAt(skin, one, move) : none),
                        width: 0.72,
                    });
                }
            } else if (isTorque(mark)) {

                const out = face.normal ?? none;

                glyphs.push({
                    ...base,
                    mark: mark.id,
                    shape: 'ring',
                    tone: 'load',
                    at: face.normal || face.axis ? face.center : spot.at,
                    move: face.normal || face.axis ? face.move : moved,
                    way: unit(mark.push!),
                    out,
                    lift: face.normal ? 6 : 0,
                    length: RING,
                    radius: face.axis ? face.radius * 1.3 : 0,
                    reach: isHole(face, spot) ? face.half : 0,
                });
            } else {

                const share = Math.sqrt(size(mark.push!) / strongest.force);

                glyphs.push(arrowOn(mark.id, mark.push!, spot, arrows.least + (arrows.most - arrows.least) * share, moved));
            }
        }

        faces.set(mark.id, own);
    }

    // Arrows at one place that point the same way stand side by side instead of in each other.
    const straight = glyphs.filter(({ shape, length }) => shape === 'arrow' && length !== arrows.field);

    for (const glyph of straight) {

        const same = straight.filter(({ at, way }) => size({ x: at.x - glyph.at.x, y: at.y - glyph.at.y, z: at.z - glyph.at.z }) < 1e-4 && dot(way, glyph.way) > 0.97);

        glyph.aside = (same.indexOf(glyph) - (same.length - 1) / 2) * arrows.apart;
    }

    if (gravity && size(gravity) > 0) glyphs.push(weigh(surface, gravity));

    return { glyphs, faces };
}

/** Mark of the arrow for the part's own weight, which nobody can pick. */
export const WEIGHT = 'own weight';

/** The own weight pulls at the middle of the part, inside it, so it shows through and stays quiet. */
function weigh({ skin, move }: Surface, gravity: Vector3): Glyph {

    const low = [Infinity, Infinity, Infinity],
        high = [-Infinity, -Infinity, -Infinity],
        sum = [0, 0, 0];

    const { position } = skin;

    for (let i = 0; i < position.length; i++) {

        low[i % 3] = Math.min(low[i % 3], position[i]);
        high[i % 3] = Math.max(high[i % 3], position[i]);

        if (move) sum[i % 3] += move[i];
    }

    const middle = low.map((value, i) => (value + high[i]) / 2);

    const points = position.length / 3;

    return {
        ...base,
        mark: WEIGHT,
        shape: 'arrow',
        tone: 'load',
        at: { x: middle[0], y: middle[1], z: middle[2] },
        move: { x: sum[0] / points, y: sum[1] / points, z: sum[2] / points },
        way: unit(gravity),
        length: 46,
        width: 0.8,
        alpha: 0.6,
        clear: 0.85,
    };
}

/** The mark that follows the pointer until it is placed. */
export const GHOST = 'ghost';

export function ghostOn({ type }: Placing, spot: Spot, read: FaceReader, { skin, move }: Surface): Glyph {

    const { x, y, z } = spot.normal;

    const moved = move ? moveAt(skin, spot, move) : none;

    const glyph = type === 'hold' ? padOn(GHOST, 'fixed', spot, read(skin.faces[spot.triangle]), moved) : arrowOn(GHOST, { x: -x, y: -y, z: -z }, spot, 64, moved);

    return { ...glyph, alpha: 0.75 };
}
