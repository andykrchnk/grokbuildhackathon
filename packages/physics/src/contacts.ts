import R from '@dimforge/rapier3d-compat';

import type { Joint, Part } from '@repo/types';

/** One collider of a part. */
export interface Solid {
    part: Part;
    dynamic: boolean;
    collider: R.Collider;
}

export interface Separation {
    hooks: R.PhysicsHooks;
    /** Parts that never collide because Rapier cannot describe how they fit together. */
    passThrough: [string, string][];
    owner: (collider: R.Collider) => string | undefined;
    /** Makes a part known that joined a running world. It collides with every other part. */
    adopt: (solid: Solid) => void;
}

// In solver units: rounding between touching shapes, and the overlap Rapier resolves without a kick.
const ROUNDING = 1e-3;

const TOUCHING = 5e-3;

/** Pairs of collider handles, in either order. */
function createPairs() {

    const pairs = new Map<number, Set<number>>();

    const add = (a: number, b: number) => (pairs.get(a) ?? pairs.set(a, new Set()).get(a)!).add(b);

    return {
        add: (a: R.Collider, b: R.Collider) => {

            add(a.handle, b.handle);
            add(b.handle, a.handle);
        },
        has: (a: number, b: number) => Boolean(pairs.get(a)?.has(b)),
    };
}

/**
 * Decides which colliders may touch. Jointed parts never do. A moving mesh collides as its convex
 * hull, which fills holes and hollows: a load in a tray or a rope around a drum would start deep
 * inside the other part and be thrown out. Such a pair uses the real surface of one of the two
 * parts. Where both have to be hollow, like two links of a chain, Rapier has no contact at all, so
 * the parts pass through each other and the result says so.
 */
export function separate({ engine, solids, joints, surface }: { engine: R.World; solids: Solid[]; joints: Joint[]; surface: (mesh: Part['mesh']) => R.ColliderDesc }): Separation {

    const jointed = new Set(joints.flatMap(({ partA, partB }) => [partA + ':' + partB, partB + ':' + partA]));

    const owners = new Map(solids.map(({ part, collider }) => [collider.handle, part.id]));

    const ignored = createPairs();

    const detailed = createPairs();

    const details = new Map<Solid, R.Collider>();

    const passThrough: [string, string][] = [];

    const isHull = ({ collider }: Solid) => collider.shapeType() === R.ShapeType.ConvexPolyhedron;

    const depth = (a: R.Collider, b: R.Collider) => -(a.contactCollider(b, 0)?.distance ?? 0);

    // The part's real surface on the same body: no mass, and it touches only the parts it is meant for.
    const detail = (solid: Solid) => {

        const known = details.get(solid);

        if (known) return known;

        const { part, collider } = solid;

        const body = collider.parent()!;

        const { x, y, z } = collider.translation();

        const at = body.translation();

        // Bodies start unrotated, so world and body directions agree here. A round collider is turned
        // inside its part; the real surface is not.
        const desc = surface(part.mesh)
            .setTranslation(x - at.x, y - at.y, z - at.z)
            .setRotation(part.transform.rotation)
            .setDensity(0)
            .setFriction(collider.friction())
            .setRestitution(collider.restitution())
            .setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);

        const created = engine.createCollider(desc, body);

        details.set(solid, created);
        owners.set(created.handle, part.id);

        return created;
    };

    const ignore = (a: Solid, b: Solid) => {

        ignored.add(a.collider, b.collider);
        a.collider.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
    };

    solids.forEach((a, index) => {

        for (const b of solids.slice(index + 1)) {

            if (a.collider.parent()?.handle === b.collider.parent()?.handle || (!a.dynamic && !b.dynamic)) continue;

            if (jointed.has(a.part.id + ':' + b.part.id)) {

                ignore(a, b);
                continue;
            }

            if ((!isHull(a) && !isHull(b)) || depth(a.collider, b.collider) <= ROUNDING) continue;

            const hollow = [
                [a, b],
                [b, a],
            ].find(([one, other]) => isHull(one) && other.collider.shapeType() !== R.ShapeType.TriMesh && depth(detail(one), other.collider) <= TOUCHING);

            if (hollow) {

                ignore(a, b);
                detailed.add(detail(hollow[0]), hollow[1].collider);
            } else if (!detail(a).intersectsShape(detail(b).shape, detail(b).translation(), detail(b).rotation())) {

                ignore(a, b);
                passThrough.push([a.part.id, b.part.id]);
            }

            // Otherwise the real parts overlap, and the simulation has to show it.
        }
    });

    const surfaces = new Set([...details.values()].map((collider) => collider.handle));

    return {
        passThrough,
        owner: (collider) => owners.get(collider.handle),
        adopt: ({ part, collider }) => void owners.set(collider.handle, part.id),
        hooks: {
            filterContactPair(a, b) {

                const touches = surfaces.has(a) || surfaces.has(b) ? detailed.has(a, b) : !ignored.has(a, b);

                return touches ? R.SolverFlags.COMPUTE_IMPULSE : null;
            },
            filterIntersectionPair: () => true,
        },
    };
}
