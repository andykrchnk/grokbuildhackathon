import type { StressFace, Vector3 } from '@repo/types';

import type { Face, Point } from './surface.ts';

export const vector = (at: ArrayLike<number>): Vector3 => ({ x: at[0], y: at[1], z: at[2] });

export const point = ({ x, y, z }: Vector3): Point => [x, y, z];

/** Four digits are more than any of this is worth. */
export const short = (value: number) => Number(value.toPrecision(4));

export const spot = (at: ArrayLike<number>) => '(' + [at[0], at[1], at[2]].map((value) => Number(value.toFixed(1))).join(', ') + ')';

const sides = [
    ['Left', 'Right'],
    ['Bottom', 'Top'],
    ['Back', 'Front'],
];

/** A name that a person would give a face. */
export function nameFace({ kind, normal, radius }: Pick<Face, 'kind' | 'normal' | 'radius'>) {

    if (kind === 'flat' && normal) {

        const axis = normal.findIndex((value) => Math.abs(value) > 0.98);

        return axis < 0 ? 'Slanted face' : sides[axis][normal[axis] > 0 ? 1 : 0] + ' face';
    }

    if (kind === 'hole') return 'Hole Ø' + short(2 * radius!) + ' mm';

    if (kind === 'round') return 'Round face Ø' + short(2 * radius!) + ' mm';

    return radius ? 'Rounding R' + short(radius) + ' mm' : 'Curved face';
}

const axes = ['X', 'Y', 'Z'];

/** Says how a part would move, from three numbers for sliding and three for turning. */
export function nameMotion(motion: ArrayLike<number>) {

    const slide = [motion[0], motion[1], motion[2]],
        turn = [motion[3], motion[4], motion[5]];

    const isTurn = Math.hypot(...turn) > Math.hypot(...slide);

    const list = (isTurn ? turn : slide).map(Math.abs);

    const axis = axes[list.indexOf(Math.max(...list))];

    return isTurn ? 'turning about its ' + axis + ' axis' : 'sliding along its ' + axis + ' axis';
}

/** A face with a point that lies on it, as others may refer to it. */
export function showFace(face: Face, at: Point): StressFace {

    const { kind, normal, axis, radius, area } = face;

    return { kind, at: vector(at), ...(normal && { normal: vector(normal) }), ...(axis && { axis: vector(axis) }), ...(radius && { radiusMm: radius }), areaMm2: area };
}
