import { makeBox, makeCylinder, makeSphere } from 'replicad';

export function design() {

    const base = makeBox([-600, -1040, -180], [600, -990, 180]);

    const post = makeBox([-30, -995, -140], [30, 30, -90]);

    const axle = makeCylinder(24, 165, [0, 0, -100], [0, 0, 1]);

    const stand = base.fuse(post).fuse(axle);

    const bob = makeSphere(75);

    const eye = makeCylinder(30, 18, [0, 0, -9]);

    const bore = makeCylinder(24.2, 20, [0, 0, -10]);

    const rod = makeCylinder(9, 800, [0, 0, 0], [0, -1, 0])
        .fuse(eye)
        .cut(bore)
        .cut(bob.clone().translate([0, -800, 0]));

    return { stand, bob, rod };
}
