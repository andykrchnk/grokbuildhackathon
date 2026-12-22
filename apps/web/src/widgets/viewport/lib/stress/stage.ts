import { Matrix4, Vector3, type Camera, type Mesh } from 'three';

import type { Vector3 as Point } from '@repo/types';
import { useAssembly } from '@/entities/assembly';
import { spotIn, useStress, useStressHover, type Skin, type Spot, type StressShape } from '@/entities/stress';

import { WEIGHT, type Glyph } from './marks';

import type { ThreeEvent } from '@react-three/fiber';

// What the tested part looks like right now. The canvas, the page over it and the pointer are
// three separate worlds; this is what they share, without a render per frame.

export interface Stage {
    /** The part's own mesh; everything about the test lives in its frame. */
    mesh: Mesh;
    skin: Skin;
    shape?: StressShape;
    /** How many times the calculated bending is drawn at this moment. */
    bend: number;
    /** The same for the length of the arrows. */
    stretch: number;
    /** Radius of the part in metres. */
    radius: number;
    glyphs: readonly Glyph[];
    /** The value under the pointer, or null to put it away. */
    probe: (spot: Spot | null, at?: ScreenPoint) => void;
    /** Puts the mark that is being placed under the pointer, or takes it away. */
    follow: (spot: Spot | null) => void;
}

export const stage: { current: Stage | null } = { current: null };

/** The part on test, if there is one on screen. */
export function useTestedPart(): string | null {

    const partId = useStress(({ isOpen, draft }) => (isOpen && draft ? draft.partId : null));

    // A sketch has only rough shapes, and a part may be gone in another version of the design.
    return useAssembly(({ model }) => (partId !== null && model && !('sketch' in model) && model.parts.some(({ id }) => id === partId) ? partId : null));
}

// ─── From the part to the screen ────────────────────────────────────────────

export interface Size {
    width: number;
    height: number;
}

export interface ScreenPoint {
    x: number;
    y: number;
}

const scratch = { point: new Vector3(), way: new Vector3(), side: new Vector3(), out: new Vector3(), view: new Matrix4(), turn: new Matrix4() };

/** The smallest signs a part gets when it is far away: no arrow is much longer than the part is wide. */
export const capOf = (radius: number) => (radius * 1.25) / 78;

/** Everything that `outlineGlyph` needs to know about the view, once per frame. */
export function viewOf({ mesh, radius, bend, stretch }: Stage, camera: Camera, { width, height }: Size) {

    const view = scratch.view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld).clone();

    const scale = view.getMaxScaleOnAxis();

    return { view, scale, camera, width, height, bend, stretch, cap: capOf(radius * scale) };
}

export type View = ReturnType<typeof viewOf>;

function toScreen(point: Vector3, { camera, width, height }: View): ScreenPoint & { ahead: boolean } {

    const ahead = point.z < -0.01;

    point.applyMatrix4(camera.projectionMatrix);

    return { x: (point.x * 0.5 + 0.5) * width, y: (0.5 - point.y * 0.5) * height, ahead };
}

/** Where a point of the part is on the screen, in pixels of the canvas. */
export function projectPoint(at: Point, move: Point, view: View) {

    return toScreen(scratch.point.set(at.x + move.x * view.bend, at.y + move.y * view.bend, at.z + move.z * view.bend).applyMatrix4(view.view), view);
}

interface OutlinePoint extends ScreenPoint {
    ahead: boolean;
    /** Radius of a pad in pixels, seen from straight above. */
    radius?: number;
}

/** A sign as a line on the screen, starting where its tag belongs. Follows the shaders in `glyphs.ts`. */
export function outlineGlyph(glyph: Glyph, view: View): OutlinePoint[] {

    const { at, move, way, out, length, from, lift, aside, reach, radius, shape } = glyph;

    const anchor = new Vector3(at.x + move.x * view.bend, at.y + move.y * view.bend, at.z + move.z * view.bend).applyMatrix4(view.view);

    const pixel = (Math.max(-anchor.z, 0.001) * 2) / (view.camera.projectionMatrix.elements[5] * view.height);

    const px = Math.min(pixel, view.cap);

    const turn = (of: Point, into: Vector3) => into.set(of.x, of.y, of.z).transformDirection(view.view);

    const along = turn(way, new Vector3());

    if (out.x || out.y || out.z) anchor.addScaledVector(turn(out, scratch.out), lift * px);

    if (reach > 0) anchor.addScaledVector(along, (along.dot(anchor) > 0 ? -1 : 1) * reach * view.scale);

    if (shape === 'pad') return [{ ...toScreen(anchor, view), radius: Math.max(Math.min(radius * view.scale * 1.12, 30 * px), 11 * px) / pixel }];

    if (shape === 'ring') {

        const start = turn(Math.abs(way.y) < 0.9 ? { x: way.z, y: 0, z: -way.x } : { x: 0, y: -way.z, z: way.y }, new Vector3());

        const beside = new Vector3().crossVectors(along, start);

        const wide = Math.max(reach > 0 ? Math.min(radius * view.scale, 54 * px) : radius * view.scale, length * px);

        return Array.from({ length: 13 }, (_, i) => {

            const angle = (i / 12) * 4.7;

            return toScreen(
                anchor
                    .clone()
                    .addScaledVector(start, Math.cos(angle) * wide)
                    .addScaledVector(beside, Math.sin(angle) * wide),
                view,
            );
        });
    }

    const side = scratch.side.crossVectors(along, scratch.way.copy(anchor).negate().normalize());

    if (side.lengthSq() > 0.0004) side.normalize();
    else side.set(1, 0, 0);

    anchor.addScaledVector(side, aside * px);

    const reachOut = length * view.stretch * px;

    const ends = [from, from + 1].map((share) => toScreen(anchor.clone().addScaledVector(along, share * reachOut), view));

    // The end away from the surface comes first.
    return from < 0 ? ends : ends.reverse();
}

// ─── The pointer ────────────────────────────────────────────────────────────

/** From a point to a line of points on the screen. */
function distanceTo(line: readonly ScreenPoint[], x: number, y: number) {

    let best = Infinity;

    line.forEach((a, i) => {

        const b = line[i + 1] ?? a;

        const dx = b.x - a.x,
            dy = b.y - a.y;

        const share = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));

        best = Math.min(best, Math.hypot(a.x + dx * share - x, a.y + dy * share - y));
    });

    return best;
}

/** The mark drawn at a place of the canvas. Signs are thin, so `near` pixels beside one still count. */
export function markAt(x: number, y: number, camera: Camera, size: Size, near: number): string | null {

    const { current } = stage;

    if (!current) return null;

    const view = viewOf(current, camera, size);

    let best = near,
        found: string | null = null;

    for (const glyph of current.glyphs) {

        if (glyph.mark === WEIGHT) continue;

        const outline = outlineGlyph(glyph, view);

        const distance = distanceTo(outline, x, y) - (outline[0]!.radius ?? 0) * 0.8;

        if (distance >= best) continue;

        best = distance;
        found = glyph.mark;
    }

    return found;
}

/** Whether a hit is on the surface that shows the test. */
const isTested = ({ object }: { object: object }) => {

    const { current } = stage;

    return Boolean(current) && (object === current!.mesh || (object as Mesh).parent === current!.mesh);
};

/** The place on the unbent part under the pointer. */
export function spotUnder({ point, faceIndex }: Pick<ThreeEvent<MouseEvent>, 'point' | 'faceIndex'>): Spot | null {

    const { current } = stage;

    if (!current || faceIndex === undefined || faceIndex === null) return null;

    const { mesh, skin, shape, bend } = current;

    return spotIn(skin, faceIndex, mesh.worldToLocal(point.clone()), shape?.move, bend);
}

/** Shows the value under the pointer, or the mark that is being placed there. */
export function pointAtPart(event: ThreeEvent<PointerEvent>) {

    const { current } = stage;

    if (!current || event.pointerType !== 'mouse') return;

    const { placing } = useStress.getState();

    // A drag turns the view and points at nothing.
    const spot = event.buttons ? null : spotUnder(event);

    if (placing) return current.follow(spot);

    const { offsetX, offsetY } = event.nativeEvent;

    current.probe(useStressHover.getState().mark ? null : spot, { x: offsetX, y: offsetY });
}

export function leavePart() {

    stage.current?.follow(null);
    stage.current?.probe(null);
}

/**
 * Answers a click on a part while a test is open. Returns false for a click that should
 * select the part as usual.
 */
export function clickPart(event: ThreeEvent<MouseEvent>, id: string): boolean {

    const { isOpen, draft, placing, place, set } = useStress.getState();

    const { current } = stage;

    if (!isOpen || !draft || !current) return false;

    if (placing) {

        // Another part may stand in front; the click is meant for the one behind it.
        if (id !== draft.partId) return true;

        const spot = spotUnder(event);

        event.stopPropagation();

        if (!spot) return true;

        const { x, y, z } = spot.at;

        current.follow(null);
        place({ x: x * 1000, y: y * 1000, z: z * 1000 }, spot.normal);

        return true;
    }

    const { mark } = useStressHover.getState();

    if (mark) {

        event.stopPropagation();
        set({ picked: mark });

        return true;
    }

    // What the eye sees there is the tested part, even with a part that stepped back in front of it.
    if (id === draft.partId || event.intersections.some(isTested)) {

        if (id === draft.partId) event.stopPropagation();

        return true;
    }

    return false;
}

/** Answers a click beside all parts. Returns false when no test is open. */
export function clickBeside(): boolean {

    const { isOpen, draft, placing, set } = useStress.getState();

    if (!isOpen || !draft || !stage.current) return false;

    // The part on test stays selected: the panel beside it is about that part.
    if (!placing) set({ picked: useStressHover.getState().mark });

    return true;
}
