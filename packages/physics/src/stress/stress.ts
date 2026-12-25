import {
    DesignFormatError,
    type Doubt,
    type Hold,
    type Load,
    type MeshData,
    type Strength,
    type StressFace,
    type StressField,
    type StressFigures,
    type StressTest,
    type Vector3,
} from '@repo/types';

import { bodies, coarsen, createGrid, type Grid, pick } from './grid.ts';
import { addPush, addWeight, type Push, traction } from './load.ts';
import { buckle, ring } from './modes.ts';
import { type Field, freeSkin, moveSkin, principal, readField, stressAt, vonMises } from './recover.ts';
import { cross, eigen, type Face, faceAt, halve, type Lattice, nameEdge, type Point, readSurface, refine, type Samples, sampleFaces, type Skin, type Surface } from './surface.ts';
import { createSystem, gather, type Grip, gripOf, type Level, locate, product, refineAnswer, solve, type System } from './system.ts';
import { isWallFurthest, strainWalls, THIN } from './thin.ts';
import { nameFace, nameMotion, point, short, showFace, spot, vector } from './words.ts';

export interface StressProblem {
    mesh: MeshData;
    /** kg/m³. */
    density: number;
    strength: Strength & { name: string };
    test: Pick<StressTest, 'holds' | 'loads' | 'gravity'>;
    /** About how many cells to cut the part into. */
    cells?: number;
}

export interface StressAnswer {
    figures: StressFigures;
    field: StressField;
}

const CELLS = 36000;

/** A finer grid when the usual one leaves the highest stress uncertain. */
const FINE_CELLS = 80000;

/** Milliseconds after which nobody waits for a second, finer answer. */
const PATIENCE = 12000;

/** Change of the highest stress between two grids that is worth a finer one, and one that is worth a warning. */
const UNSURE = 0.1,
    ROUGH = 0.15;

/** Smallest radius that the calculation shows well, in cells: of a hole, and of a rounded inside corner. */
const HOLE = 2,
    ROUNDING = 1;

/** How much higher the stress really gets beside a hole or a groove that is too small for the cells, and in a rounding. */
const HIDDEN = { hole: 3, rounding: 2 };

/** Share of the deformation that may still be wrong before the numbers count as unsettled. */
const UNSETTLED = 1e-3;

/** How many of its lowest frequencies a part gets, unless walls that are too thin hide some. */
const TONES = 3;

/** Share of the highest stress from which a thin wall counts as one that carries the load, and how far off a guess at its bending may be. */
const CARRIES = 0.75,
    GUESS = 1.5;

/** Below this share of its pull, bending does not matter: a wall that is only pulled comes out right, however thin it is. */
const BENT = 0.2;

/** A bend that the coarser grid shows less than half of is too thin for the cells, and may really be stressed this many times as much. */
const GROWS = 2;

/** How far below the skin, in cells, such a bend may end. */
const SHALLOW = [1.5, 2, 2.5, 3];

/** Share of the highest stress from which such a bend is worth a finer grid. */
const RISING = 0.35;

/** How far around a point, in cells, the wall has to look like that too. One point also reads low where larger cells cut a curved skin. */
const AROUND = 4;

/** Share of the highest stress from which bending makes a thin wall move, and not what it stands on. */
const BENDS = 0.02;

/** How the refusal of a setup begins that leaves the part free to move. */
const LOOSE = 'Nothing stops the part from ';

/** How far off a point may be and still mean the nearest face: a share of the part's size, and at most this many millimetres. */
const NEAR = { share: 1 / 8, mm: 8 };

/** How many times farther away the next face has to be. Closer than that, either of the two could be meant. */
const CLEARER = 1.5;

/** About how many points the picture of a part gets, and how many more go where the stress changes quickly. */
const POINTS = 7000,
    MORE_POINTS = 4000;

interface HeldFace {
    hold: Hold;
    faces: Set<number>;
    samples: Samples;
    /** Which samples of a resting face still touch. */
    touches: Uint8Array;
}

interface PushedFace {
    load: Load;
    faces: Set<number>;
    push: Push;
}

/** Strength of one part: where it bends, how far, and how much more it could take. */
export function testStress(problem: StressProblem): StressAnswer {

    const surface = readPart(problem.mesh);

    const { answer, isUnclear, isThin, isSettled } = attempt(problem, surface, problem.cells ?? CELLS);

    // A finer grid takes about three times as long.
    const isSlow = answer.figures.check.ms > PATIENCE;

    // It cannot settle a stress that has no limit either, such as one in a sharp corner.
    if (problem.cells || isSlow || !isUnclear || answer.figures.doubts.some(({ kind }) => kind === 'corner' || kind === 'hold')) return answer;

    // How a part rings and buckles hardly depends on the grid, unless its walls were too thin for the first one.
    return attempt(problem, surface, FINE_CELLS, isThin || !isSettled ? undefined : answer.figures).answer;
}

/** The faces of a part, largest first, each with a point that lies on it. */
export function listFaces(mesh: MeshData): StressFace[] {

    const surface = readPart(mesh);

    // A part can have thousands of faces, so none of them looks through the triangles of all others.
    const members = surface.faces.map((): number[] => []);

    surface.faceOf.forEach((face, t) => void members[face].push(t));

    return surface.faces.map((face, i) => showFace(face, pointOn(surface, i, members[i])));
}

/** Whether a test was refused because its holds leave the part free to move. An error from another process brings only its text along. */
export const isLoose = (error: unknown): error is DesignFormatError => error instanceof DesignFormatError && error.message.startsWith(LOOSE);

/** Where somebody pointed who did not quite hit the part. */
export interface StressSpot {
    /** Number of the face that is nearest. */
    face: number;
    /** Such as "top face". */
    name: string;
    distanceMm: number;
    /** The nearest place on that face. Absent when the point is too far off, or when another face is about as near. */
    at?: Vector3;
}

/** The faces that points are at. A point beside the part gets a place on it when it is clear which face was meant. */
export function locatePoints(mesh: MeshData, points: Vector3[]): StressSpot[] {

    const surface = readPart(mesh);

    const size = sizeOf(surface);

    const near = Math.max(reachOf(size), Math.min(NEAR.mm, size * NEAR.share));

    return points.map((at) => {

        const { face, distance, spot, next } = faceAt(surface, point(at));

        const isClear = !next || next.distance >= distance * CLEARER || isInHole(surface, face, point(at));

        return { face, name: nameFace(surface.faces[face]).toLowerCase(), distanceMm: short(distance), ...(distance <= near && isClear && { at: vector(spot) }) };
    });
}

/** Whether a point lies in the empty space of a hole. However thin the plate is, its sides are not meant then. */
function isInHole({ points, triangles, faceOf, faces }: Surface, face: number, at: Point) {

    const { kind, axis, center, radius } = faces[face];

    if (kind !== 'hole' || !axis || !radius) return false;

    const along = (from: ArrayLike<number>, i = 0) => axis.reduce((sum, value, k) => sum + value * (from[i * 3 + k] - center[k]), 0);

    const depth = along(at);

    if (Math.hypot(...at.map((value, k) => value - center[k] - depth * axis[k])) >= radius) return false;

    let low = Infinity,
        high = -Infinity;

    triangles.forEach((v, i) => {

        if (faceOf[Math.floor(i / 3)] !== face) return;
        low = Math.min(low, along(points, v));
        high = Math.max(high, along(points, v));
    });

    // Right in its mouth, the face around the hole may be meant just as well.
    const inside = (high - low) * 0.05;

    return depth > low + inside && depth < high - inside;
}

const sizeOf = ({ low, high }: Surface) => Math.hypot(...high.map((v, k) => v - low[k]));

/** How far a point may lie beside the part and still count as on it, in millimetres. */
const reachOf = (size: number) => Math.max(1, 0.03 * size);

function readPart(mesh: MeshData) {

    const surface = readSurface(mesh);

    if (!surface.areas.length || surface.volume <= 0) throw new DesignFormatError('This part has no volume to test.');

    return surface;
}

function pointOn({ points, triangles, areas, faceOf, faces }: Surface, face: number, members: Iterable<number> = areas.keys()): Point {

    const { center, kind } = faces[face];

    let best = -1,
        nearest = Infinity;

    const own = [...members].filter((t) => faceOf[t] === face);

    const largest = own.reduce((most, t) => Math.max(most, areas[t]), 0);

    const middle = (t: number) =>
        [0, 1, 2].map((k) => (points[triangles[t * 3] * 3 + k] + points[triangles[t * 3 + 1] * 3 + k] + points[triangles[t * 3 + 2] * 3 + k]) / 3) as Point;

    for (const t of own) {

        if (areas[t] < largest * 0.05) continue;

        const d = kind === 'flat' ? Math.hypot(...middle(t).map((v, k) => v - center[k])) : -areas[t];

        if (d >= nearest) continue;
        nearest = d;
        best = t;
    }

    return middle(best);
}

function attempt({ density, strength, test }: Omit<StressProblem, 'mesh'>, surface: Surface, target: number, known?: Pick<StressFigures, 'buckling' | 'frequenciesHz'>) {

    const started = performance.now();

    const { grid: whole, used, reach } = cut(surface, target);

    const lattice = { origin: whole.origin, step: whole.size.map((edge) => edge / 2) };

    const held = test.holds.map((hold, i) => holdFaces(surface, hold, i, lattice, reach));

    const pushed = test.loads.map((load, i) => pushFaces(surface, load, i, lattice, reach, held));

    if (!pushed.length && !test.gravity) throw new DesignFormatError('Nothing pushes on the part. Add a load or its own weight.');

    const weight = test.gravity && (point(test.gravity).map((g) => g * density * 1e-9) as Point);

    const { grid, dropped, drift } = checkHeld(whole, surface, held, pushed, weight);

    settle(grid, surface, strength.poisson, held, pushed, weight, drift);

    const system = createSystem(grid, strength.poisson, gripsOf(held, drift));

    const load = loadOf(system, pushed, weight);

    // The coarser grid comes first: its answer starts the fine one off and shows how much the grid matters.
    const second = system.levels.length > 1 ? solve(system, gather(system, 0, load), { at: 1, tolerance: 1e-3 }).u : undefined;

    const { u, left } = solve(system, load, { start: second && refineAnswer(system, 1, second) });

    const fine = system.levels[0];

    const field = readField(fine, u);

    const edge = Math.max(...grid.size);

    const even = refine(surface, Math.max(edge, Math.sqrt((4.5 * surface.areas.reduce((sum, area) => sum + area, 0)) / POINTS)), POINTS * 3);

    const measure = createMeasure(strength);

    const touched = new Set([...held, ...pushed].flatMap(({ faces }) => [...faces]));

    const { skin, stress } = sharpen(even, Math.min(...grid.size), (spots) => readSkin(fine, field, spots, touched, measure).value);

    const { move } = moveSkin(fine, u, skin);

    // The picture is coarser than the grid, so the highest stress is looked for between its points too.
    const close = zoomIn(skin, stress, Math.min(...grid.size));

    const nearHold = markHolds(grid, held, close.points);

    const { value: closeStress, by } = readSkin(fine, field, close, touched, measure);

    const peak = findPeak(closeStress, nearHold);

    const wide = second && readField(system.levels[1], second);

    const before = wide && readSkin(system.levels[1], wide, close, touched, measure).value;

    const readBefore = (spots: Spots) => (wide ? readSkin(system.levels[1], wide, spots, touched, measure).value : new Float64Array(spots.owners.length));

    // When the highest stress sits in such a bend itself, nothing hides behind it.
    const rising =
        before && before[peak] * GROWS > closeStress[peak] ? findRising(grid, skin, stress, closeStress[peak], readBefore, (points) => markHolds(grid, held, points)) : 0;

    const change = before && closeStress[peak] ? Math.abs(closeStress[peak] - before[findPeak(before, nearHold)]) / closeStress[peak] : 0;

    const modulus = strength.youngGPa * 1000;

    let far = 0,
        reachMm = 0;

    for (let v = 0; v * 3 < move.length; v++) {

        for (let k = 0; k < 3; k++) move[v * 3 + k] /= modulus;

        const length = Math.hypot(move[v * 3], move[v * 3 + 1], move[v * 3 + 2]);

        if (length > reachMm) {

            reachMm = length;
            far = v;
        }
    }

    const peakMPa = closeStress[peak];

    const peakAt = close.points.slice(peak * 3, peak * 3 + 3);

    const applied = addUp(pushed);

    const work = applied?.unit === 'N' ? workOf(system, pushed, { load, u, second }) / modulus : 0;

    const snap = known || !peakMPa ? undefined : buckle(system, [field, wide], modulus, strength.limitMPa / peakMPa);

    const factor = known?.buckling ?? (snap?.isSettled ? snap.factor : undefined);

    const across = (2 * surface.volume) / surface.areas.reduce((sum, area) => sum + area, 0) / edge;

    const volume = field.volume.reduce((sum, v) => sum + v, 0);

    const figures: StressFigures = {
        strength,
        peakMPa: short(peakMPa),
        peakBy: by[peak],
        peakAt: vector(peakAt),
        peakOn: placeOf(surface, close.owners[peak], peakAt, held, pushed, grid.size),
        safety: Math.min(1e6, short(peakMPa ? strength.limitMPa / peakMPa : 1e6)),
        deflectionMm: short(reachMm),
        deflectionAt: vector(skin.points.slice(far * 3, far * 3 + 3)),
        ...(applied && { applied }),
        ...(applied && work > 0 && { stiffnessNPerMm: short(applied.value ** 2 / work) }),
        ...(factor && { buckling: short(factor) }),
        // A part that is free to slide has no lowest frequency of its own.
        frequenciesHz: known?.frequenciesHz ?? (drift ? [] : ring(system, modulus, density * 1e-12, TONES).map(short)),
        massG: short(volume * density * 1e-6),
        volumeMm3: short(volume),
        sizeMm: short(Math.hypot(...surface.high.map((v, k) => v - surface.low[k]))),
        places: [...held.map(({ hold, faces }) => showPlace(surface, hold, faces)), ...pushed.map(({ load, faces }) => showPlace(surface, load, faces))],
        reactions: balance(
            held.map((face) => react(face, system, u)),
            system,
            load,
        ),
        use: spread(field, measure, strength.limitMPa),
        check: { cells: grid.cells.length, cellMm: short(edge), across: short(across), change: short(change), ms: Math.round(performance.now() - started) },
        doubts: [],
    };

    const hidden = findHidden({ surface, grid, held, skin, stress, peakMPa, edge });

    const thin = findThin(
        fine,
        field,
        u,
        strength.poisson,
        measure,
        peakMPa,
        isWallFurthest(
            grid,
            held.map(({ samples }) => samples.at),
            skin.points,
            move,
        ),
    );

    const isFlimsy = Boolean(snap?.wall ?? snap?.isRough);

    figures.doubts = doubtsOf(figures, {
        surface,
        grid,
        peakAt,
        peakFace: close.owners[peak],
        nearHold: nearHold[peak],
        dropped,
        isPatched: surface.solids > bodies(whole).sizes.length,
        held,
        hidden,
        isSettled: left < UNSETTLED,
        isThin: Boolean(thin),
        isHiding: rising * GROWS > 1,
        buckles: snap?.factor ? (snap.isSettled ? (isFlimsy ? 'sooner' : undefined) : 'somewhere') : undefined,
    });

    // A finer grid only helps with what it can show.
    const finer = Math.cbrt(used / FINE_CELLS);

    return {
        isThin: Boolean(thin),
        isSettled: (!snap || (snap.isSettled && !isFlimsy)) && (drift || figures.frequenciesHz.length === TONES),
        answer: { figures, field: pack(skin, surface, stress, move, reachMm) },
        isUnclear:
            used < FINE_CELLS &&
            (figures.check.change >= UNSURE ||
                (thin ? thin >= THIN * finer : rising > RISING) ||
                (isFlimsy && (snap?.wall?.share ?? THIN) >= THIN * finer) ||
                hidden.some(({ cells, least }) => cells < least && cells >= least * finer)),
    };
}

/** What the forces alone do as they bend the part, for a modulus of 1. The weight and pressures would count towards it otherwise. */
function workOf(system: System, pushed: PushedFace[], { load, u, second }: { load: Float64Array; u: Float64Array; second?: Float64Array }) {

    const forces = pushed.filter(({ push }) => Math.hypot(...push.force));

    const only = loadOf(system, forces);

    if (only.every((value, i) => value === load[i])) return product(load, u);

    if (!second) return product(only, solve(system, only).u);

    // The coarse grid is quick, and it is off by the same share for all loads together.
    const [few, all] = [gather(system, 0, only), gather(system, 0, load)];

    const together = product(all, second);

    return product(few, solve(system, few, { at: 1, tolerance: 1e-3 }).u) * (together ? product(load, u) / together : 1);
}

/** A detail that is too small for the cells, where the stress really gets higher than calculated. */
interface Hidden {
    name: string;
    face?: number;
    kind: keyof typeof HIDDEN;
    /** Its radius in cells, and the smallest that would show well. */
    cells: number;
    least: number;
}

/** Usual thickness of the walls that are too thin for the cells and take a good part of the load or bend furthest, as a share of a cell. */
function findThin(level: Level, field: Field, u: Float64Array, poisson: number, measure: Measure, peakMPa: number, isFurthest: boolean) {

    const { index, thin } = level.grid;

    const shares: number[] = [];

    for (const [place, bent] of strainWalls(level, field, u, poisson)) {

        const { share, isFoot } = thin!.get(place)!;

        // The foot of a wall is pulled along by what it stands on.
        const pulled = isFoot ? 0 : Math.max(...Array.from({ length: 8 }, (_, q) => index[place] * 8 + q).map((q) => (field.volume[q] ? measure(field.stress, q).value : 0)));

        const isPulled = bent < BENT * pulled;

        if ((!isPulled && pulled + GUESS * bent > CARRIES * peakMPa) || (isFurthest && bent > BENDS * peakMPa)) shares.push(share);
    }

    return shares.sort((a, b) => a - b)[shares.length >> 1];
}

/** Whether the part ends a few cells below a point of its skin. */
function isShallow({ index, counts, origin, size }: Grid, { points, normals }: Skin, v: number) {

    return SHALLOW.some((depth) => {

        const [x, y, z] = [0, 1, 2].map((k) => Math.floor((points[v * 3 + k] - origin[k]) / size[k] - depth * normals[v * 3 + k]));

        const isInside = x >= 0 && y >= 0 && z >= 0 && x < counts[0] && y < counts[1] && z < counts[2];

        return !isInside || index[x + counts[0] * (y + counts[1] * z)] < 0;
    });
}

/** The highest stress in thin walls, away from the holds, that the coarser grid shows less than half of, as a share of the peak. */
function findRising(grid: Grid, skin: Skin, stress: Float64Array, peakMPa: number, readBefore: (spots: Spots) => Float64Array, distanceOf: (points: Float64Array) => Float64Array) {

    const owners = ownersOf(skin);

    const high = [...stress.keys()].filter((v) => stress[v] > RISING * peakMPa && isShallow(grid, skin, v));

    const pick = (list: Float64Array) => Float64Array.from(high.flatMap((v) => [list[v * 3], list[v * 3 + 1], list[v * 3 + 2]]));

    const points = pick(skin.points);

    const before = readBefore({ points, normals: pick(skin.normals), owners: high.map((v) => owners[v]) });

    const nearHold = distanceOf(points);

    const low = high.map((v, i) => nearHold[i] > 1.2 && before[i] * GROWS < stress[v]);

    const isWall = (i: number) => {

        let balance = 0;

        for (let j = 0; j < high.length; j++) if ([0, 1, 2].every((k) => Math.abs(points[j * 3 + k] - points[i * 3 + k]) < AROUND * grid.size[k])) balance += low[j] ? 1 : -1;

        return balance >= 0;
    };

    const worst = [...low.keys()]
        .filter((i) => low[i])
        .sort((i, j) => stress[high[j]] - stress[high[i]])
        .find(isWall);

    return worst === undefined ? 0 : stress[high[worst]] / peakMPa;
}

/** Small details that could really be the weakest spot: the stress around them is high enough for that. */
function findHidden(input: { surface: Surface; grid: Grid; held: HeldFace[]; skin: Skin; stress: Float64Array; peakMPa: number; edge: number }): Hidden[] {

    const { surface, grid, held, skin, stress, peakMPa, edge } = input;

    const fixed = new Set(held.flatMap(({ faces }) => [...faces]));

    const most = new Float64Array(surface.faces.length);

    ownersOf(skin).forEach((face, v) => (most[face] = Math.max(most[face], stress[v])));

    const found = surface.faces.flatMap((face, i): Hidden[] => {

        const kind = face.kind === 'hole' ? 'hole' : face.kind === 'curved' && face.isInside ? 'rounding' : undefined;

        if (!kind || !face.radius || fixed.has(i)) return [];

        const cells = face.radius / edge,
            least = kind === 'hole' ? HOLE : ROUNDING;

        // Most of the extra stress shows already when only little is missing.
        const higher = 1 + (HIDDEN[kind] - 1) * Math.min(1, 2 * (1 - cells / least));

        return cells < least && most[i] * higher > peakMPa ? [{ name: nameFace(face), face: i, kind, cells, least }] : [];
    });

    if (found.length) return found;

    const { grooves = new Float64Array(0) } = grid.gaps ?? {};

    const isStressed = (g: number) =>
        stress.some((value, v) => value * HIDDEN.hole > peakMPa && Math.hypot(...[0, 1, 2].map((k) => skin.points[v * 3 + k] - grooves[g + k])) < edge * 1.5);

    const step = 3 * Math.max(1, Math.ceil(grooves.length / 3 / 200));

    for (let g = 0; g < grooves.length; g += step) if (isStressed(g)) return [{ name: 'A narrow groove', kind: 'hole', cells: 0, least: 1 }];

    return [];
}

/** Cuts the part into cells, more than asked when that opens a slot, and says how far from its skin a point may lie. */
function cut(surface: Surface, target: number) {

    let grid: Grid,
        used = target;

    try {

        grid = createGrid(surface, target);

        const { slot } = grid.gaps ?? {};

        // A slot that the cells shut would make one solid piece of two, so it is worth smaller ones, unless they shut it too.
        if (slot !== undefined && target < FINE_CELLS && (!slot || slot > Math.min(...grid.size) * Math.cbrt(target / FINE_CELLS))) {

            const finer = createGrid(surface, FINE_CELLS);

            if (finer.gaps?.slot === undefined) [grid, used] = [finer, FINE_CELLS];
        }
    } catch (error) {

        throw new DesignFormatError(error instanceof Error ? error.message : 'This part cannot be cut into cells.');
    }

    if (!grid.cells.length) throw new DesignFormatError('This part has no volume to test.');

    return { grid, used, reach: reachOf(sizeOf(surface)) };
}

function findFaces(surface: Surface, on: Hold['on'], reach: number, name: string) {

    return new Set(
        on.map((at) => {

            const { face, distance, next } = faceAt(surface, point(at));

            const show = (one: number) => 'its ' + nameFace(surface.faces[one]).toLowerCase() + ' at ' + spot(pointOn(surface, one));

            // With both of them named, one more try is enough.
            const isUnclear = next && next.distance < distance * CLEARER;

            if (distance > reach)
                throw new DesignFormatError(
                    name +
                        ' points at ' +
                        spot(point(at)) +
                        ', which is ' +
                        short(distance) +
                        ' mm away from the part. The nearest ' +
                        (isUnclear ? 'are ' + show(face) + ' and ' + show(next.face) : 'is ' + show(face)) +
                        '.',
                );

            return face;
        }),
    );
}

function holdFaces(surface: Surface, hold: Hold, i: number, lattice: Lattice, reach: number): HeldFace {

    const faces = findFaces(surface, hold.on, reach, hold.label ?? 'Hold ' + (i + 1));

    const samples = sampleFaces(surface, faces, lattice);

    if (hold.kind !== 'fixed') for (const face of faces) if (surface.faces[face].axis) roundOff(surface.faces[face], samples);

    return { hold, faces, samples, touches: new Uint8Array(samples.count).fill(1) };
}

/** A mesh has flat facets around a hole. Pins and shafts feel the circle instead, or they could not turn. */
function roundOff({ kind, axis, center, radius }: Face, { at, normal, count }: Samples) {

    if (!axis || !radius || kind === 'curved') return;

    for (let s = 0; s < count; s++) {

        const from = [0, 1, 2].map((k) => at[s * 3 + k] - center[k]);

        const along = from.reduce((sum, v, k) => sum + v * axis[k], 0);

        const out = from.map((v, k) => v - along * axis[k]);

        const length = Math.hypot(...out);

        if (Math.abs(length - radius) > radius * 0.05) continue;

        const way = kind === 'hole' ? -1 : 1;

        for (let k = 0; k < 3; k++) normal[s * 3 + k] = (way * out[k]) / length;
    }
}

function pushFaces(surface: Surface, load: Load, i: number, lattice: Lattice, reach: number, held: HeldFace[]): PushedFace {

    const name = load.label ?? 'Load ' + (i + 1);

    const faces = findFaces(surface, load.on, reach, name);

    const stuck = held.find((other) => other.hold.kind === 'fixed' && [...faces].every((face) => other.faces.has(face)));

    if (stuck) throw new DesignFormatError(name + ' pushes on a face that is held still, so it would do nothing. Put it on another face.');

    const samples =
        load.kind === 'spot'
            ? sampleFaces(surface, faces, refineFor(lattice, load.radiusMm), { at: point(load.on[0]), radius: load.radiusMm })
            : sampleFaces(surface, faces, lattice);

    if (!samples.count) throw new DesignFormatError(name + ' does not touch the part. Move it or make its spot larger.');

    const isPin = load.kind === 'force' && !load.through && [...faces].every((face) => surface.faces[face].kind === 'hole');

    return {
        load,
        faces,
        push: {
            samples,
            force: load.kind === 'force' || load.kind === 'spot' ? point(load.force) : [0, 0, 0],
            moment: load.kind === 'torque' ? (point(load.torque).map((v) => v * 1000) as Point) : [0, 0, 0],
            pressure: load.kind === 'pressure' ? load.pressureMPa : 0,
            ...(load.kind === 'force' && load.through && { through: point(load.through) }),
            isPin,
        },
    };
}

/** Splits a lattice until a small spot covers several of its squares. */
function refineFor({ origin, step }: Lattice, radius: number): Lattice {

    const parts = Math.min(64, Math.max(1, Math.ceil((4 * Math.max(...Array.from(step))) / radius)));

    return { origin, step: Array.from(step, (edge) => edge / parts) };
}

function loadOf(system: System, pushed: PushedFace[], weight?: Point) {

    const level = system.levels[0];

    const load = new Float64Array(level.nodes.length * 3);

    for (const { push } of pushed) addPush(level, load, push);

    if (weight) addWeight(level, load, weight);

    return load;
}

/** The holds as springs. Whatever the holds leave free gets a spring too soft to carry anything. */
function gripsOf(held: HeldFace[], drift: boolean): Grip[] {

    const grips = held.map(({ hold, samples, touches }): Grip => ({ samples: hold.kind === 'rests' ? choose(samples, touches) : samples, sliding: hold.kind !== 'fixed' }));

    // Any stiffer, it would hold down the side of a thin plate that lifts off.
    return drift ? [...grips, ...held.map(({ samples }): Grip => ({ samples, sliding: false, part: 1e-11 }))] : grips;
}

function choose({ at, normal, area }: Samples, touches: Uint8Array): Samples {

    const kept = [...touches.keys()].filter((s) => touches[s]);

    const triple = (list: Float64Array) => Float64Array.from(kept.flatMap((s) => [list[s * 3], list[s * 3 + 1], list[s * 3 + 2]]));

    return { count: kept.length, at: triple(at), normal: triple(normal), area: Float64Array.from(kept, (s) => area[s]) };
}

/** Makes sure that the holds keep every piece in place, and leaves out loose pieces that carry nothing. */
function checkHeld(grid: Grid, surface: Surface, held: HeldFace[], pushed: PushedFace[], weight?: Point) {

    const { group, sizes } = bodies(grid);

    const size = Math.hypot(...surface.high.map((v, k) => v - surface.low[k]));

    const middle = surface.low.map((v, k) => (v + surface.high[k]) / 2) as Point;

    const pieces = sizes.map(() => ({ hold: new Float64Array(36), force: new Float64Array(6), total: 0, loaded: 0 }));

    const pieceAt = (samples: Samples, s: number) => pieces[group[locate({ grid }, samples.at, s * 3, samples.normal).cell]];

    const arm = (at: ArrayLike<number>, i: number) => [0, 1, 2].map((k) => (at[i + k] - middle[k]) / size);

    for (const { hold, samples, touches } of held) {

        for (let s = 0; s < samples.count; s++) {

            const piece = touches[s] && pieceAt(samples, s);

            if (!piece) continue;

            const r = arm(samples.at, s * 3);

            const ways = hold.kind === 'fixed' ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [samples.normal.subarray(s * 3, s * 3 + 3)]; // prettier-ignore

            piece.total += samples.area[s];

            for (const way of ways) {

                const row = [...way, ...cross(r, way)];

                for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) piece.hold[i * 6 + j] += samples.area[s] * row[i] * row[j];
            }
        }
    }

    const press = (piece: (typeof pieces)[number], f: number[], r: number[]) => {

        [...f, ...cross(r, f)].forEach((value, i) => (piece.force[i] += value));
        piece.loaded += Math.hypot(...f);
    };

    for (const { push } of pushed) {

        const pull = traction(push);

        for (let s = 0; s < push.samples.count; s++) {

            const piece = pieceAt(push.samples, s);

            if (piece) press(piece, [0, 1, 2].map((k) => pull[s * 3 + k] * push.samples.area[s]), arm(push.samples.at, s * 3)); // prettier-ignore
        }
    }

    const cellVolume = grid.size[0] * grid.size[1] * grid.size[2];

    const isHeavy = weight && Math.hypot(...weight) > 0;

    if (isHeavy) {

        grid.cells.forEach((place, c) => {

            const at = [place % grid.counts[0], Math.floor(place / grid.counts[0]) % grid.counts[1], Math.floor(place / (grid.counts[0] * grid.counts[1]))].map(
                (v, k) => grid.origin[k] + (v + 0.5) * grid.size[k],
            );

            const filled = grid.fill.subarray(c * 64, c * 64 + 64).reduce((sum, v) => sum + v, 0) / (64 * 255);

            press(
                pieces[group[c]],
                weight.map((v) => v * filled * cellVolume),
                arm(at, 0),
            );
        });
    }

    let drift = false;

    const loose = new Set<number>();

    pieces.forEach((piece, id) => {

        const load = Math.hypot(...piece.force);

        const { values, vectors } = eigen(piece.hold, 6);

        const free = values.map((_, i) => i).filter((i) => values[i] <= piece.total * 1e-8);

        if (free.length === 6 && pieces.length > 1 && (!piece.loaded || sizes[id] < grid.cells.length * 0.002 || !pushed.length)) return void loose.add(id);

        const pulls = free.map((i) => Math.abs(piece.force.reduce((sum, f, k) => sum + f * vectors[k * 6 + i], 0)));

        const worst = pulls.indexOf(Math.max(...pulls));

        if (free.length && pulls[worst] > 1e-3 * Math.max(load, piece.loaded)) {

            if (free.length === 6 && pieces.length > 1)
                throw new DesignFormatError(
                    'The part is made of ' + pieces.length + ' separate pieces and a load pushes on one that nothing holds. Join the pieces or hold each of them.',
                );

            const motion = free.length === 6 ? piece.force : [0, 1, 2, 3, 4, 5].map((k) => vectors[k * 6 + free[worst]]);

            throw new DesignFormatError(LOOSE + nameMotion(motion) + ' under this load. Add a hold, or fix one that slides or rests.');
        }

        drift ||= free.length > 0;
    });

    if (loose.size === pieces.length) throw new DesignFormatError('The holds do not touch the part.');

    if (!loose.size) return { grid, dropped: 0, drift };

    return { grid: pick(grid, [...group.keys()].filter((c) => !loose.has(group[c]))), dropped: loose.size, drift }; // prettier-ignore
}

/** Finds which part of a resting face still touches once the part has bent. */
function settle(grid: Grid, surface: Surface, poisson: number, held: HeldFace[], pushed: PushedFace[], weight: Point | undefined, drift: boolean) {

    const resting = held.filter(({ hold }) => hold.kind === 'rests');

    if (!resting.length) return;

    const coarse = Math.max(...grid.counts) > 8 ? coarsen(grid) : grid;

    for (let round = 0; round < 12; round++) {

        const system = createSystem(coarse, poisson, gripsOf(held, drift || round > 0));

        const { u } = solve(system, loadOf(system, pushed, weight), { tolerance: 1e-3 });

        let changed = 0,
            touching = 0;

        for (const { samples, touches } of resting) {

            for (let s = 0; s < samples.count; s++) {

                const lift = -dot(pull(system, u, samples, s), samples.normal, s * 3);

                const next = lift < 0 ? 1 : 0;

                if (next !== touches[s]) changed += samples.area[s];
                touches[s] = next;
                touching += next * samples.area[s];
            }
        }

        if (!touching && resting.length === held.length) throw new DesignFormatError('This load lifts the part off what it rests on. Fix a face, or push the other way.');

        if (changed <= 0.002 * resting.reduce((sum, { samples }) => sum + samples.area.reduce((all, a) => all + a, 0), 0)) break;
    }

    try {

        checkHeld(grid, surface, held, pushed, weight);
    } catch (error) {

        if (!(error instanceof DesignFormatError)) throw error;

        throw new DesignFormatError('This load tips the part over or lifts it off what it rests on. Fix a face, or move the load.');
    }
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>, i: number) => a[0] * b[i] + a[1] * b[i + 1] + a[2] * b[i + 2];

/** Displacement at a sample, for a modulus of 1. */
function pull({ levels: [level] }: System, u: Float64Array, samples: Samples, s: number): Point {

    const { cell, shape } = locate(level, samples.at, s * 3, samples.normal);

    const out: Point = [0, 0, 0];

    if (cell >= 0) for (let n = 0; n < 8; n++) for (let k = 0; k < 3; k++) out[k] += shape[n] * u[level.corners[cell * 8 + n] * 3 + k];

    return out;
}

const quote = (label?: string) => label && '“' + label + '”';

/** The faces of a hold or load in words, with the point where its mark belongs. */
function showPlace(surface: Surface, { id, on, ...rest }: Hold | Load, faces: Set<number>): StressFigures['places'][number] {

    const list = [...faces];

    const names = list.map((face) => nameFace(surface.faces[face]));

    const { kind, center, normal, axis } = surface.faces[list[0]];

    const others = list.length - 1;

    const isRound = kind === 'hole' || kind === 'round';

    return {
        id,
        name: !others ? names[0] : names.every((name) => name === names[0]) ? list.length + ' × ' + names[0] : names[0] + ' and ' + others + ' more',
        at: rest.kind === 'spot' ? on[0] : vector(isRound ? center : pointOn(surface, list[0])),
        ...(kind === 'flat' && normal && { normal: vector(normal) }),
        ...(isRound && axis && { axis: vector(axis) }),
        faces: list,
    };
}

/** What a hold has to bear, about the middle of its faces. */
function react({ hold, samples, touches }: HeldFace, system: System, u: Float64Array) {

    const grip = gripOf(system.levels[0].grid);

    const total = samples.area.reduce((sum, a) => sum + a, 0);

    const middle = [0, 1, 2].map((k) => samples.area.reduce((sum, a, s) => sum + a * samples.at[s * 3 + k], 0) / total);

    const force = [0, 0, 0],
        moment = [0, 0, 0];

    let touching = 0;

    for (let s = 0; s < samples.count; s++) {

        if (!touches[s]) continue;
        touching += samples.area[s];

        const move = pull(system, u, samples, s);

        const along = dot(move, samples.normal, s * 3);

        const f = move.map((v, k) => -grip * samples.area[s] * (hold.kind === 'fixed' ? v : along * samples.normal[s * 3 + k]));

        const m = cross(
            middle.map((v, k) => samples.at[s * 3 + k] - v),
            f,
        );

        for (let k = 0; k < 3; k++) {

            force[k] += f[k];
            moment[k] += m[k] / 1000;
        }
    }

    return { hold, middle, force, moment, touching: Math.min(1, touching / total) };
}

/**
 * What the holds bear, made to balance the loads exactly. The holds hardly give way, so a long lever leaves
 * their share a little off. Only fixed faces can take the rest in every direction.
 */
function balance(found: ReturnType<typeof react>[], system: System, load: Float64Array): StressFigures['reactions'] {

    const [{ nodes, span, grid }] = system.levels;

    const force = [0, 0, 0],
        moment = [0, 0, 0];

    const add = (at: number[], f: number[]) => {

        const m = cross(at, f);

        for (let k = 0; k < 3; k++) {

            force[k] += f[k];
            moment[k] += m[k] / 1000;
        }
    };

    nodes.forEach((place, i) => {

        const at = [place % span[0], Math.floor(place / span[0]) % span[1], Math.floor(place / (span[0] * span[1]))].map((v, k) => grid.origin[k] + v * grid.size[k]);

        add(at, [load[i * 3], load[i * 3 + 1], load[i * 3 + 2]]);
    });

    const fixed = found.filter(({ hold }) => hold.kind === 'fixed');

    const all = fixed.reduce((sum, one) => sum + Math.hypot(...one.force), 0);

    const isFixed = all > 0 && fixed.length === found.length;

    for (const one of found) add(one.middle, one.force);

    if (isFixed) {

        const missing = [...force];

        for (const one of fixed) {

            const share = Math.hypot(...one.force) / all;

            const extra = missing.map((v) => -v * share);

            add(one.middle, extra);
            one.force = one.force.map((v, k) => v + extra[k]);
        }

        for (const one of found) for (let k = 0; k < 3; k++) moment[k] += one.moment[k];

        const left = [...moment];

        for (const one of fixed)
            one.moment = one.moment.map((v, k) => v - (left[k] * Math.hypot(...one.force)) / fixed.reduce((sum, other) => sum + Math.hypot(...other.force), 0));
    }

    // What the sums leave behind is nothing.
    const clean = (list: number[]) => vector(list.map((v) => (Math.abs(v) < 1e-9 ? 0 : short(v))));

    return found.map(({ hold, force, moment, touching }) => ({
        hold: hold.id,
        forceN: clean(force),
        momentNm: clean(moment),
        ...(hold.kind === 'rests' && { touching: short(touching) }),
    }));
}

/** One number for how bad a stress is, comparable with the limit of the material. */
function createMeasure({ brittle, limitMPa, crushMPa = Infinity }: Strength) {

    if (!brittle) return (stress: Float64Array, v: number) => ({ value: vonMises(stress, v), by: 'distortion' as const });

    return (stress: Float64Array, v: number) => {

        const [most, least] = principal(stress, v);

        const push = (-least * limitMPa) / crushMPa;

        return { value: Math.max(0, most, push), by: push > most ? ('push' as const) : ('pull' as const) };
    };
}

type Measure = ReturnType<typeof createMeasure>;

/** Points on the skin, each with the face that it lies on. */
interface Spots {
    points: Float64Array;
    normals: Float64Array;
    owners: ArrayLike<number>;
}

function readSkin(level: System['levels'][number], field: Field, { points, normals, owners }: Spots, touched: Set<number>, measure: Measure) {

    const stress = stressAt(level, field, points, normals);

    const value = new Float64Array(owners.length),
        by = new Array<StressFigures['peakBy']>(owners.length);

    for (let v = 0; v < owners.length; v++) {

        if (!touched.has(owners[v])) freeSkin(stress, v, normals, v * 3);

        const one = measure(stress, v);

        value[v] = one.value;
        by[v] = one.by;
    }

    return { value, by };
}

/** Face that every point of a skin belongs to. */
function ownersOf({ points, triangles, faceOf }: Skin) {

    const owners = new Uint32Array(points.length / 3);

    triangles.forEach((v, i) => (owners[v] = faceOf[Math.floor(i / 3)]));

    return owners;
}

/**
 * Reads the stress on the skin, and cuts the skin closer wherever the stress halfway along an edge is not
 * what its two ends suggest. Beside a sharp corner the picture would otherwise miss the highest stress.
 */
function sharpen(even: Skin, step: number, read: (spots: Spots) => Float64Array) {

    let skin = even,
        stress = read({ ...skin, owners: ownersOf(skin) });

    const most = stress.length + MORE_POINTS;

    for (let left = 3; left && stress.length < most; left--) {

        const { points, normals, triangles, faceOf } = skin;

        const peak = stress.reduce((highest, value) => Math.max(highest, value), 0);

        const at: number[] = [],
            out: number[] = [],
            owners: number[] = [],
            ends: [number, number][] = [];

        const seen = new Set<number>();

        for (let i = 0; i < triangles.length; i++) {

            const a = triangles[i],
                b = triangles[i % 3 === 2 ? i - 2 : i + 1];

            const key = Math.min(a, b) * stress.length + Math.max(a, b);

            if (seen.has(key) || Math.max(stress[a], stress[b]) < peak * 0.2) continue;
            seen.add(key);

            const along = [0, 1, 2].map((k) => points[b * 3 + k] - points[a * 3 + k]);

            if (Math.hypot(...along) < step * 0.9) continue;

            const normal = [0, 1, 2].map((k) => normals[a * 3 + k] + normals[b * 3 + k]);

            const length = Math.hypot(...normal) || 1;

            at.push(...along.map((v, k) => points[a * 3 + k] + v / 2));
            out.push(...normal.map((v) => v / length));
            owners.push(faceOf[Math.floor(i / 3)]);
            ends.push([a, b]);
        }

        const middle = read({ points: Float64Array.from(at), normals: Float64Array.from(out), owners });

        const sides = ends
            .map(([a, b], i) => ({ a, b, value: middle[i], off: Math.abs(middle[i] - (stress[a] + stress[b]) / 2) }))
            .filter(({ off }) => off > peak * 0.03)
            // Where the stress is high it matters most. Every round gets its share, so the worst places end up the closest.
            .sort((one, two) => two.off * two.value ** 2 - one.off * one.value ** 2)
            .slice(0, Math.ceil((most - stress.length) / left));

        if (!sides.length) break;
        cutAt(sides.map(({ a, b }) => nameEdge(points, a, b)));
    }

    // The highest stress can still hide inside a triangle, where the middles of its sides say nothing about it.
    for (let round = 0; round < 3; round++) {

        const { points, triangles } = skin;

        const close = zoomIn(skin, stress, step);

        const inside = read(close);

        const peak = inside.reduce((highest, value) => Math.max(highest, value), 0);

        const hiding = new Set<number>();

        inside.forEach((value, i) => {

            const t = close.within[i];

            const corners = Math.max(stress[triangles[t * 3]], stress[triangles[t * 3 + 1]], stress[triangles[t * 3 + 2]]);

            if (value > peak * 0.85 && value - corners > peak * 0.02) hiding.add(t);
        });

        if (!hiding.size) break;
        cutAt([...hiding].flatMap((t) => [0, 1, 2].map((e) => nameEdge(points, triangles[t * 3 + e], triangles[t * 3 + ((e + 1) % 3)]))));
    }

    return { skin, stress };

    function cutAt(names: string[]) {

        // The points from before keep their number and their stress.
        const known = stress.length;

        skin = halve(skin, new Set(names));

        const fresh = read({ points: skin.points.subarray(known * 3), normals: skin.normals.subarray(known * 3), owners: ownersOf(skin).subarray(known) });

        stress = Float64Array.from([...stress, ...fresh]);
    }
}

/** Closer points inside the most stressed triangles of the skin, about `step` apart, and the triangle of each. */
function zoomIn({ points, normals, triangles, faceOf }: Skin, stress: Float64Array, step: number): Spots & { within: number[] } {

    const most = Float64Array.from(faceOf, (_, t) => Math.max(stress[triangles[t * 3]], stress[triangles[t * 3 + 1]], stress[triangles[t * 3 + 2]]));

    const worst = [...most.keys()].sort((a, b) => most[b] - most[a]).slice(0, 600);

    const at: number[] = [],
        out: number[] = [],
        owners: number[] = [],
        within: number[] = [];

    const seen = new Set<string>();

    for (const t of worst) {

        const corners = [0, 1, 2].map((e) => triangles[t * 3 + e] * 3);

        const long = Math.max(...[0, 1, 2].map((e) => Math.hypot(...[0, 1, 2].map((k) => points[corners[e] + k] - points[corners[(e + 1) % 3] + k]))));

        const parts = Math.min(6, Math.max(1, Math.ceil(long / step)));

        for (let i = 0; i <= parts; i++) {

            for (let j = 0; j <= parts - i; j++) {

                const share = [i / parts, j / parts, (parts - i - j) / parts];

                const mix = (list: Float64Array) => [0, 1, 2].map((k) => share.reduce((sum, s, e) => sum + s * list[corners[e] + k], 0));

                const place = mix(points);

                const key = faceOf[t] + ' ' + place.map((v) => v.toFixed(4)).join(' ');

                if (seen.has(key)) continue;
                seen.add(key);

                const normal = mix(normals);

                const length = Math.hypot(...normal) || 1;

                at.push(...place);
                out.push(...normal.map((v) => v / length));
                owners.push(faceOf[t]);
                within.push(t);
            }
        }
    }

    return { points: Float64Array.from(at), normals: Float64Array.from(out), owners, within };
}

/** Distance of every point to the nearest hold, in cells, up to about two. */
function markHolds(grid: Grid, held: HeldFace[], points: Float64Array) {

    const near = new Map<number, number[]>();

    const { origin, size, counts } = grid;

    const cellOf = (at: ArrayLike<number>, i: number) => [0, 1, 2].map((k) => Math.min(counts[k] - 1, Math.max(0, Math.floor((at[i + k] - origin[k]) / size[k]))));

    const place = ([x, y, z]: number[]) => x + counts[0] * (y + counts[1] * z);

    for (const { samples, touches } of held) {

        for (let s = 0; s < samples.count; s++) {

            if (!touches[s]) continue;

            const at = place(cellOf(samples.at, s * 3));

            const list = near.get(at);

            const spotAt = [samples.at[s * 3], samples.at[s * 3 + 1], samples.at[s * 3 + 2]];

            if (list) list.push(...spotAt);
            else near.set(at, spotAt);
        }
    }

    return Float64Array.from({ length: points.length / 3 }, (_, v) => {

        const [cx, cy, cz] = cellOf(points, v * 3);

        let best = Infinity;

        for (let z = Math.max(0, cz - 2); z <= Math.min(counts[2] - 1, cz + 2); z++) {

            for (let y = Math.max(0, cy - 2); y <= Math.min(counts[1] - 1, cy + 2); y++) {

                for (let x = Math.max(0, cx - 2); x <= Math.min(counts[0] - 1, cx + 2); x++) {

                    const list = near.get(place([x, y, z]));

                    if (list) for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(...[0, 1, 2].map((k) => (list[i + k] - points[v * 3 + k]) / size[k])));
                }
            }
        }

        return best;
    });
}

/** The most stressed point. The calculated stress right at the rim of a hold has no limit, so that rim is skipped. */
function findPeak(stress: Float64Array, distance: Float64Array) {

    let best = -1;

    for (let v = 0; v < stress.length; v++) if (distance[v] > 1.2 && (best < 0 || stress[v] > stress[best])) best = v;

    return best < 0 ? stress.indexOf(stress.reduce((most, value) => Math.max(most, value), 0)) : best;
}

function addUp(pushed: PushedFace[]): StressFigures['applied'] {

    const sum = (read: (push: Push) => number) => pushed.reduce((all, { push }) => all + read(push), 0);

    const force = sum((push) => Math.hypot(...push.force)),
        torque = sum((push) => Math.hypot(...push.moment)) / 1000,
        pressure = Math.max(0, ...pushed.map(({ push }) => Math.abs(push.pressure)));

    if (force) return { value: short(force), unit: 'N' };

    if (torque) return { value: short(torque), unit: 'N·m' };

    return pressure ? { value: short(pressure), unit: 'MPa' } : undefined;
}

/** Share of the volume in ten bands of stress. */
function spread(field: Field, measure: Measure, limit: number) {

    const bands = new Array<number>(10).fill(0);

    let total = 0;

    for (let q = 0; q < field.volume.length; q++) {

        if (!field.volume[q]) continue;
        total += field.volume[q];
        bands[Math.min(9, Math.floor((measure(field.stress, q).value / limit) * 10))] += field.volume[q];
    }

    return bands.map((volume) => Number((volume / total).toFixed(5)));
}

function placeOf(surface: Surface, face: number, at: Float64Array, held: HeldFace[], pushed: PushedFace[], size: Grid['size']) {

    const near = (samples: Samples) => {

        let best = Infinity;

        for (let s = 0; s < samples.count; s++) best = Math.min(best, Math.hypot(...[0, 1, 2].map((k) => samples.at[s * 3 + k] - at[k])));

        return best <= 4 * Math.max(...size);
    };

    const hold = held.findIndex(({ samples }) => near(samples)),
        load = pushed.findIndex(({ push }) => near(push.samples));

    const beside = hold >= 0 ? (quote(held[hold].hold.label) ?? 'hold ' + (hold + 1)) : load >= 0 ? (quote(pushed[load].load.label) ?? 'load ' + (load + 1)) : undefined;

    return nameFace(surface.faces[face]) + (beside ? ', next to ' + beside : '');
}

interface Case {
    surface: Surface;
    grid: Grid;
    peakAt: Float64Array;
    peakFace: number;
    /** Cells between the highest stress and the nearest hold. */
    nearHold: number;
    dropped: number;
    /** The cells hold solids together that nothing in the drawing does. */
    isPatched: boolean;
    held: HeldFace[];
    hidden: Hidden[];
    isSettled: boolean;
    isThin: boolean;
    /** A bend that hardly shows yet may be stressed more than the place with the highest stress. */
    isHiding: boolean;
    /** It buckles at a load that could not be worked out, or before the one that was. */
    buckles?: 'somewhere' | 'sooner';
}

function doubtsOf(figures: StressFigures, { surface, grid, peakAt, peakFace, nearHold, dropped, isPatched, held, hidden, isSettled, isThin, isHiding, buckles }: Case): Doubt[] {

    const doubts: Doubt[] = [];

    const edge = Math.max(...grid.size);

    const percent = (share: number) => Math.round(share * 100) + '%';

    const { change } = figures.check;

    if (isAtCorner(surface.corners, peakAt, edge * 2))
        doubts.push({
            kind: 'corner',
            text: 'The highest stress sits in a sharp inside corner. How high it really gets depends on how round that corner is, so round it and test again.',
        });
    else if (nearHold < 2.5 && change > UNSURE)
        doubts.push({ kind: 'hold', text: 'The highest stress sits at the rim of a hold. A real joint spreads it over a wider area, so take the number as a guide.' });
    // What is said about a detail that is too small explains the difference better.
    else if (change > ROUGH && !hidden.some(({ face }) => face === peakFace))
        doubts.push({ kind: 'detail', text: 'A finer grid still moved the highest stress by ' + percent(change) + '. The part has details too small for this calculation.' });

    if (!isSettled) doubts.push({ kind: 'detail', text: 'The calculation did not settle, because the part is too intricate for it. Every number here is rough.' });

    if (buckles)
        doubts.push({
            kind: 'detail',
            text:
                buckles === 'sooner'
                    ? 'The part may buckle sooner than it says, because its walls are too thin for the cells of this calculation.'
                    : 'The part may buckle, but the load for that could not be worked out.',
        });

    const slot = grid.gaps?.slot;

    if (slot !== undefined)
        doubts.push({
            kind: 'detail',
            text:
                (slot ? 'A gap of ' + short(Number(slot.toPrecision(2))) + ' mm' : 'A narrow gap') +
                ' is too narrow for this calculation and counts as solid, so the part is weaker than it says.',
        });
    else if (isPatched)
        doubts.push({
            kind: 'detail',
            text: 'The part is made of solids that touch or overlap but were never fused. They count as one here, so the numbers where they meet are rough.',
        });

    if (isThin) doubts.push({ kind: 'detail', text: 'The walls are thinner than the cells of this calculation, so the part may bend further and be stressed more than it says.' });
    // A sharp corner makes the highest stress just as rough.
    else if (isHiding && !doubts.some(({ kind }) => kind === 'corner'))
        doubts.push({ kind: 'detail', text: 'Some walls are hardly thicker than the cells of this calculation. They may really be stressed up to twice as much as it says.' });

    if (hidden.length) {

        const [{ name, kind }] = hidden.toSorted((one, two) => HIDDEN[two.kind] - HIDDEN[one.kind] || one.cells - two.cells);

        const others = hidden.length - 1;

        doubts.push({
            kind: 'small',
            text:
                name +
                (others ? ' and ' + others + ' more are' : ' is') +
                ' too small for this calculation. The stress there may really get up to ' +
                (kind === 'hole' ? 'three times' : 'twice') +
                ' as high as calculated.',
        });
    }

    held.forEach(({ hold }, i) => {

        const { touching } = figures.reactions[i];

        if (touching !== undefined && touching < 0.4)
            doubts.push({ kind: 'lifts', text: 'Only ' + percent(touching) + ' of ' + (hold.label ?? 'hold ' + (i + 1)) + ' still touches. The rest of the face lifts off.' });
    });

    if (dropped)
        doubts.push({
            kind: 'loose',
            text:
                dropped === 1
                    ? 'One loose piece of the part is not held by anything and was left out.'
                    : dropped + ' loose pieces of the part are not held by anything and were left out.',
        });

    return doubts.slice(0, 8);
}

function isAtCorner(corners: Float64Array, at: Float64Array, reach: number) {

    for (let c = 0; c < corners.length; c += 6) {

        const along = [0, 1, 2].map((k) => corners[c + 3 + k] - corners[c + k]),
            from = [0, 1, 2].map((k) => at[k] - corners[c + k]);

        const t = Math.min(1, Math.max(0, from.reduce((sum, v, k) => sum + v * along[k], 0) / along.reduce((sum, v) => sum + v * v, 1e-30)));

        if (Math.hypot(...from.map((v, k) => v - t * along[k])) < reach) return true;
    }

    return false;
}

/** The skin with its colours, small enough to send to a phone. */
function pack(skin: Skin, { low, high, faces }: Surface, stress: Float64Array, move: Float64Array, reachMm: number): StressField {

    const span = low.map((v, k) => Math.max(high[k] - v, 1e-9)) as Point;

    const peakMPa = stress.reduce((most, value) => Math.max(most, value), 0);

    return {
        points: stress.length,
        position: encode(Uint16Array.from(skin.points, (value, i) => Math.round(((value - low[i % 3]) / span[i % 3]) * 65535))),
        low: vector(low),
        span: vector(span),
        triangles: encode(stress.length > 0xffff ? skin.triangles : Uint16Array.from(skin.triangles)),
        faces: encode(Uint16Array.from(skin.faceOf)),
        names: faces.map(nameFace),
        stress: encode(Uint16Array.from(stress, (value) => (peakMPa ? Math.round((value / peakMPa) * 65535) : 0))),
        peakMPa,
        move: encode(Int16Array.from(move, (value) => (reachMm ? Math.round((value / reachMm) * 32767) : 0))),
        reachMm,
    };
}

function encode({ buffer, byteOffset, byteLength }: Uint16Array | Uint32Array | Int16Array) {

    const bytes = new Uint8Array(buffer, byteOffset, byteLength);

    let text = '';

    for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode(...bytes.subarray(i, i + 0x2000));

    return btoa(text);
}
