import {
    BoxGeometry,
    EdgesGeometry,
    ExtrudeGeometry,
    Group,
    InstancedMesh,
    LineBasicMaterial,
    LineSegments,
    Matrix4,
    Mesh,
    MeshStandardMaterial,
    Quaternion,
    Shape,
    Vector3,
    type Material,
} from 'three';

import type { Surfaces } from '@/entities/assembly';

import { POSE, type Machine, type Replay } from '../model/machine-file';
import { clamp, glide, part, settle } from '../model/timeline';

import { LIT } from './floor';
import { createPiece } from './pieces';

import type { Act } from './act';

// Units of the stage in one metre of the rover, which is 60 cm long.
const SCALE = 6.4;

/** The test course from the side, in metres: level ground, a slope of 15 degrees and the platform. */
const LEVEL = 0.72346;

const course = [
    [-2.2, 0],
    [1, 0],
    [3.7, LEVEL],
    [13, LEVEL],
] as const;

/** The road is a slab of this height in metres, so it lies on the floor instead of in it. */
const SLAB = 0.045;

/** The course of the test is 4 m wide. A narrower one shows the same slope and reads as a road. */
const WIDTH = 0.98;

/** The line that the rover has to cross, in metres from the start. */
const GOAL = 5;

const BUILD = 1.7,
    RUN = 4,
    LEAVE = RUN + 6.8,
    END = LEAVE + 1;

const looks = {
    dark: { road: '#121419', edge: '#8790a0', mark: '#646d7c', goal: '#50dfb1' },
    light: { road: '#c9ced6', edge: '#79828f', mark: '#7f8897', goal: '#11845e' },
};

function heightAt(x: number) {

    return clamp((x - 1) / 2.7) * LEVEL;
}

/** Lets the road come out of the dark and end in it, so only the stretch around the rover shows. Its side ends in the dark below. */
function fadeAway<T extends Material>(material: T, end: { value: number }) {

    material.transparent = true;

    material.onBeforeCompile = (shader) => {

        shader.uniforms.uEnd = end;
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlace;').replace(
            '#include <project_vertex>',
            `#include <project_vertex>
            vec4 place = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
                place = instanceMatrix * place;
            #endif
            vPlace = (modelMatrix * place).xyz;`,
        );
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;\nuniform float uEnd;')
            .replace(
                '#include <color_fragment>',
                `#include <color_fragment>\ndiffuseColor.a *= (1.0 - smoothstep(2.4, 6.2, length(vPlace.xz - ${LIT}))) * (1.0 - smoothstep(uEnd - 2.5, uEnd, vPlace.x)) * smoothstep(-3.0, 0.2, vPlace.y);`,
            );
    };

    material.customProgramCacheKey = () => 'sign-in-road';

    return material;
}

function createRoad() {

    const shape = new Shape();

    shape.moveTo(course[0][0], -SLAB);

    for (const [x, y] of course) shape.lineTo(x, y);

    shape.lineTo(course[course.length - 1][0], -SLAB);

    const solid = new ExtrudeGeometry(shape, { depth: WIDTH, bevelEnabled: false }).translate(0, 0, -WIDTH / 2);

    const rim = new EdgesGeometry(solid, 5);

    const box = new BoxGeometry();

    const end = { value: 0 };

    const road = fadeAway(new MeshStandardMaterial({ roughness: 0.82, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }), end);

    const edge = fadeAway(new LineBasicMaterial(), end);

    const mark = fadeAway(new MeshStandardMaterial({ roughness: 0.9 }), end);

    const goal = fadeAway(new MeshStandardMaterial({ roughness: 0.6 }), end);

    const slab = new Mesh(solid, road);

    slab.receiveShadow = true;

    // A mark every half metre on both sides, longer at every full one.
    const spots = Array.from({ length: 28 }, (_, i) => -2 + i / 2).flatMap((x) => [-1, 1].map((side) => ({ x, side })));

    const marks = new InstancedMesh(box, mark, spots.length);

    const tilt = new Quaternion();

    spots.forEach(({ x, side }, i) => {

        const length = Number.isInteger(x) ? 0.1 : 0.05;

        const slope = x > 1 && x < 3.7 ? Math.PI / 12 : 0;

        tilt.setFromAxisAngle(new Vector3(0, 0, 1), slope);
        marks.setMatrixAt(i, new Matrix4().compose(new Vector3(x, heightAt(x) + 0.0012, side * (WIDTH / 2 - 0.03 - length / 2)), tilt, new Vector3(0.012, 0.002, length)));
    });

    const line = new Mesh(box, goal);

    line.position.set(GOAL, LEVEL + 0.0015, 0);
    line.scale.set(0.05, 0.003, WIDTH - 0.02);
    line.receiveShadow = true;

    const group = new Group();

    group.add(slab, new LineSegments(rim, edge), marks, line);
    // Before the floor, which then stays hidden behind the road although the road is see-through.
    group.children.forEach((each, order) => (each.renderOrder = order - 9));

    return {
        group,
        /** `reach` is where the road ends on the stage. */
        show: (reach: number, opacity: number) => {

            group.visible = opacity > 0.004;
            end.value = reach;

            for (const material of [road, mark, goal]) material.opacity = opacity;

            edge.opacity = opacity * 0.7;
        },
        setDark: (dark: boolean) => {

            const look = looks[dark ? 'dark' : 'light'];

            road.color.set(look.road);
            edge.color.set(look.edge);
            mark.color.set(look.mark);
            goal.color.set(look.goal);
            goal.emissive.set(look.goal);
            goal.emissiveIntensity = dark ? 0.45 : 0;
        },
        dispose: () => {

            marks.dispose();

            for (const each of [solid, rim, box, road, edge, mark, goal]) each.dispose();
        },
    };
}

/** Reads the recorded poses between two moments. */
function createReader({ rate, frames, poses }: Replay, count: number) {

    const turn = new Quaternion();

    return (time: number, order: number, position: Vector3, rotation: Quaternion) => {

        const exact = clamp(time * rate, 0, frames - 1.001);

        const frame = Math.floor(exact);

        const from = (frame * count + order) * POSE;

        const to = from + count * POSE;

        const x = exact - frame;

        position.set(poses[from], poses[from + 1], poses[from + 2]).lerp(new Vector3(poses[to], poses[to + 1], poses[to + 2]), x);
        rotation.fromArray(poses, from + 3).slerp(turn.fromArray(poses, to + 3), x);
    };
}

export function createRover({ parts, replay }: Machine, surfaces: Surfaces): Act {

    if (!replay) throw new Error('The rover has no recorded run.');

    const pieces = parts.map((each, order) => createPiece(each, order, surfaces));

    const road = createRoad();

    const group = new Group();

    group.scale.setScalar(SCALE);
    group.add(road.group, ...pieces.map((each) => each.group));

    const read = createReader(replay, parts.length);

    const middle = new Vector3();

    const still = new Quaternion();

    /** Where the chassis is at this moment of the act. */
    function drive(time: number) {

        read(Math.max(0, time - RUN), 0, middle, still);

        return middle;
    }

    const start = drive(0).clone();

    function ground(time: number): [number, number] {

        const { x, y } = drive(time);

        // The rover climbs a little in the picture as well.
        return [(x - start.x) * SCALE, (y - start.y) * SCALE * 0.86];
    }

    return {
        group,
        duration: END,
        opening: 0,
        resume: 0,
        whole: RUN,
        ground,
        pose: (time) => {

            const [x, y] = ground(time);

            group.position.set(-x, SLAB * SCALE - y, 0);

            const gone = glide(part(time, LEAVE, 1));

            road.show(-7 + 18 * glide(part(time, 1, 1.8)), 1 - gone);

            pieces.forEach((each, order) => {

                read(Math.max(0, time - RUN), order, each.group.position, each.group.quaternion);

                // The chassis comes from above, then the wheels slide onto their axles.
                const arrival = part(time, BUILD + (order ? 0.55 + order * 0.16 : 0), 1.15);

                const away = 1 - settle(arrival);

                if (order) each.group.position.z += Math.sign(each.group.position.z) * away * 0.42;
                else each.group.position.y += away * 0.4;

                each.fade(part(arrival, 0, 0.3) * (1 - gone));
            });
        },
        view: (time) => {

            const x = glide(part(time, RUN - 0.6, 6.4));

            return { turn: 0.66 - 0.98 * x, height: 0.34 - 0.13 * Math.sin(Math.PI * x), span: 7.4 - 0.9 * x, target: [0.5, 0.9, 0] };
        },
        note: (time) => {

            if (time < RUN) {

                const seated = pieces.filter((_, order) => time > BUILD + (order ? 0.55 + order * 0.16 : 0) + 0.45).length;

                return { text: (seated === pieces.length ? '' : seated + ' / ') + pieces.length + ' parts' };
            }

            const distance = drive(time).x - start.x;

            return { text: distance.toFixed(2) + ' m', passed: distance >= GOAL };
        },
        setDark: road.setDark,
        dispose: () => {

            road.dispose();
            pieces.forEach((each) => each.dispose());
        },
    };
}
