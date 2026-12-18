import { makeCylinder } from 'replicad';

export function design() {

    // All lengths in mm. Centre each solid on its local Z axis.
    const axle = makeCylinder(5, 40, [0, 0, -20]);

    const blank = makeCylinder(40, 12, [0, 0, -6]);

    const bore = makeCylinder(5.2, 14, [0, 0, -7]);

    const wheel = blank.cut(bore);

    return { axle, wheel };
}
