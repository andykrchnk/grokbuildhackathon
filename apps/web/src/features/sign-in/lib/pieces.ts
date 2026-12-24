import { Group, LineSegments, Mesh, type LineBasicMaterial, type Material as Surface, type Plane } from 'three';

import { createShape, describeLook, type Surfaces } from '@/entities/assembly';

import type { MachinePart } from '../model/machine-file';

/** One part on the stage. The group moves, the mesh and its outlines stay where the design has them. */
export interface Piece {
    id: string;
    group: Group;
    /** 0 hides the part, 1 shows it in full. */
    fade: (opacity: number) => void;
    /** Cuts the part off at these planes. */
    clip: (planes: Plane[]) => void;
    dispose: () => void;
}

/** The shared surface again, with an opacity of its own. */
function unshare<T extends Surface>(shared: T): T {

    const own = shared.clone() as T;

    // `clone` leaves out what turns a plain material into the surface of the workspace.
    own.onBeforeCompile = shared.onBeforeCompile;
    own.customProgramCacheKey = shared.customProgramCacheKey;
    // From the start, because changing it later would compile another shader in the middle of a scene.
    own.transparent = true;

    return own;
}

export function createPiece({ id, material, positions, index }: MachinePart, order: number, surfaces: Surfaces): Piece {

    const look = describeLook(material, order);

    const { geometry, edges } = createShape(positions, index);

    const face = unshare(surfaces.face(look, 'none'));

    const line = unshare<LineBasicMaterial>(surfaces.edge(look, 'none'));

    const strength = line.opacity;

    face.depthWrite = true;

    const mesh = new Mesh(geometry, face);

    const outline = new LineSegments(edges, line);

    const group = new Group();

    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh, outline);

    return {
        id,
        group,
        fade: (opacity) => {

            group.visible = opacity > 0.004;
            mesh.castShadow = opacity > 0.5;
            face.opacity = opacity;
            line.opacity = strength * opacity;
        },
        clip: (planes) => {

            face.clippingPlanes = planes;
            line.clippingPlanes = planes;
        },
        dispose: () => {

            geometry.dispose();
            edges.dispose();
            face.dispose();
            line.dispose();
        },
    };
}

/** Two parts out of one: the triangles whose three corners all pass, and the rest. */
export function splitPart(whole: MachinePart, id: string, passes: (x: number, y: number, z: number) => boolean): [taken: MachinePart, rest: MachinePart] {

    const { positions, index } = whole;

    const sides: [number[], number[]] = [[], []];

    for (let i = 0; i < index.length; i += 3) {

        const corners = [index[i], index[i + 1], index[i + 2]];

        const inside = corners.every((corner) => passes(positions[corner * 3], positions[corner * 3 + 1], positions[corner * 3 + 2]));

        sides[inside ? 0 : 1].push(...corners);
    }

    const [taken, rest] = sides.map((corners) => {

        const places = new Map<number, number>();

        const own = corners.map((corner) => {

            const place = places.get(corner) ?? places.size;

            places.set(corner, place);

            return place;
        });

        const points = new Float32Array(places.size * 3);

        for (const [corner, place] of places) points.set(positions.subarray(corner * 3, corner * 3 + 3), place * 3);

        return { positions: points, index: Uint32Array.from(own) };
    });

    return [
        { ...whole, ...taken, id },
        { ...whole, ...rest },
    ];
}
