import { Shape, Path } from 'three';

export function gearProfile(teeth: number, lightened: boolean) {

    const shape = new Shape();

    const pitch = (teeth * 3.15) / 48;

    const step = (2 * Math.PI) / teeth;

    for (let tooth = 0; tooth < teeth; tooth++) {

        for (const [offset, height] of [
            [-0.5, -0.16],
            [-0.32, -0.16],
            [-0.24, 0],
            [-0.15, 0.115],
            [0.15, 0.115],
            [0.24, 0],
            [0.32, -0.16],
        ]) {

            const angle = (tooth + offset) * step;

            const x = Math.cos(angle) * (pitch + height),
                y = Math.sin(angle) * (pitch + height);

            if (!tooth && offset === -0.5) shape.moveTo(x, y);
            else shape.lineTo(x, y);
        }
    }

    shape.closePath();
    function bore(x: number, y: number, radius: number) {

        const hole = new Path();

        hole.absarc(x, y, radius, 0, Math.PI * 2, true);
        shape.holes.push(hole);
    }

    bore(0, 0, 0.26);

    if (lightened) {

        const count = teeth === 32 ? 8 : 6;

        for (let i = 0; i < count; i++) {

            const angle = (i * 2 * Math.PI) / count;

            bore(Math.cos(angle) * pitch * 0.61, Math.sin(angle) * pitch * 0.61, teeth === 32 ? 0.374 : 0.144);
        }
    }

    return shape;
}
