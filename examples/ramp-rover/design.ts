import { makeBox, makeCylinder } from 'replicad';

export function design() {

    // Millimetres, Y up. The shoulder sits 2 mm inboard of the rotating wheel.
    let chassis = makeBox([-300, -45, -155], [300, 32, 155]).chamfer(18);

    for (const x of [-210, 210]) {

        chassis = chassis.fuse(makeCylinder(31, 326, [x, -50, -163])).fuse(makeCylinder(12, 432, [x, -50, -216]));
    }

    // Recessed cooling slots, two protective side rails and a front sensor pod.
    let cover = makeBox([-205, 30, -94], [115, 64, 94]).chamfer(10);

    for (let x = -167; x < 90; x += 30) {

        cover = cover.cut(makeBox([x, 54, -65], [x + 12, 68, 65]));
    }

    chassis = chassis.fuse(cover);

    for (const z of [-120, 120]) {

        chassis = chassis.fuse(makeBox([-257, 25, z - 8], [257, 50, z + 8]).chamfer(5));
    }

    let sensor = makeBox([157, 26, -76], [239, 81, 76]).chamfer(11);

    for (const z of [-42, 42]) {

        sensor = sensor.fuse(makeCylinder(18, 19, [231, 53, z], [1, 0, 0])).cut(makeCylinder(13, 9, [245, 53, z], [1, 0, 0]));
    }

    chassis = chassis.fuse(sensor);

    // Recess the open wheel web on both sides, leaving a continuous outer tread.
    const tire = makeCylinder(100, 50, [0, 0, -25]).cut(makeCylinder(78, 54, [0, 0, -27]));

    let wheel = tire
        .fuse(makeCylinder(81, 24, [0, 0, -12]))
        .fuse(makeCylinder(30, 50, [0, 0, -25]))
        .cut(makeCylinder(12.2, 54, [0, 0, -27]));

    for (let i = 0; i < 8; i++) {

        const angle = (i * Math.PI) / 4;

        wheel = wheel.cut(makeCylinder(16, 30, [54 * Math.cos(angle), 54 * Math.sin(angle), -15]));
    }

    return { chassis, wheel };
}
