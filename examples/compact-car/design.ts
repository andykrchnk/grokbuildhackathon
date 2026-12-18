import { makeBox, makeCylinder } from 'replicad';

export function design() {

    const chassis = makeBox([-140, 22, -48], [140, 48, 48]);

    const wheel = makeCylinder(40, 24, [0, 0, -12], [0, 0, 1]);

    return {
        chassis,
        wheel,
    };
}
