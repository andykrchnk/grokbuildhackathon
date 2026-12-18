import { makeBox, makeCylinder } from 'replicad';

export function design() {

    const chassis = makeBox([-300, -45, -155], [300, 45, 155]);

    const wheel = makeCylinder(100, 50, [0, 0, -25], [0, 0, 1]);

    return { chassis, wheel };
}
