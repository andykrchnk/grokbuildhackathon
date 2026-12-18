import { makeBox, makeCylinder } from 'replicad';

export function design() {

    const pinR = 3.5;

    const holeR = 3.7;

    const hubR = 10;

    const barW = 14;

    const O2x = 0;

    const O2y = 0;

    const Ax = -10.704062;

    const Ay = 34.371839;

    const Bx = 80.814612;

    const By = 59.853843;

    const O4x = 85;

    const O4y = 0;

    const cyl = (r: number, z0: number, z1: number, x: number, y: number) => makeCylinder(r, z1 - z0, [x, y, z0], [0, 0, 1]);

    const link = (x1: number, y1: number, x2: number, y2: number, z0: number, z1: number, past: number) => {

        const dx = x2 - x1;

        const dy = y2 - y1;

        const len = Math.hypot(dx, dy);

        const ang = (Math.atan2(dy, dx) * 180) / Math.PI;

        return makeBox([-past, -barW / 2, z0], [len + past, barW / 2, z1])
            .rotate(ang, [0, 0, 0], [0, 0, 1])
            .translate([x1, y1, 0]);
    };

    const base = makeBox([-28, -24, 0], [118, 28, 6])
        .fuse(cyl(14, 0, 8, O2x, O2y))
        .fuse(cyl(14, 0, 8, O4x, O4y))
        .fuse(cyl(pinR, 0, 20, O2x, O2y))
        .fuse(cyl(pinR, 0, 40, O4x, O4y));

    const crank = link(O2x, O2y, Ax, Ay, 12, 18, 10)
        .fuse(cyl(hubR, 12, 18, O2x, O2y))
        .fuse(cyl(hubR, 12, 18, Ax, Ay))
        .fuse(cyl(pinR, 12, 30, Ax, Ay))
        .cut(cyl(holeR, 11, 19, O2x, O2y));

    const coupler = link(Ax, Ay, Bx, By, 22, 28, 10)
        .fuse(cyl(hubR, 22, 28, Ax, Ay))
        .fuse(cyl(hubR, 22, 28, Bx, By))
        .fuse(cyl(pinR, 22, 40, Bx, By))
        .cut(cyl(holeR, 21, 29, Ax, Ay));

    const rockerAng = (Math.atan2(By - O4y, Bx - O4x) * 180) / Math.PI;

    const arm = 60;

    const extension = makeBox([arm - 4, -barW / 2, 32], [arm + 62, barW / 2, 38])
        .rotate(rockerAng, [0, 0, 0], [0, 0, 1])
        .translate([O4x, O4y, 0]);

    const blade = makeBox([arm + 48, -40, 32], [arm + 58, 40, 38])
        .rotate(rockerAng, [0, 0, 0], [0, 0, 1])
        .translate([O4x, O4y, 0]);

    const rocker = link(O4x, O4y, Bx, By, 32, 38, 10)
        .fuse(cyl(hubR, 32, 38, O4x, O4y))
        .fuse(cyl(hubR, 32, 38, Bx, By))
        .fuse(extension)
        .fuse(blade)
        .cut(cyl(holeR, 31, 39, O4x, O4y))
        .cut(cyl(holeR, 31, 39, Bx, By));

    return { base, crank, coupler, rocker };
}
