import { Group, Plane, Vector3 } from 'three';

import type { Surfaces } from '@/entities/assembly';

import { at, glide, part, settle, SWING_RATE, swingOf, type Keys } from '../model/timeline';

import { createPiece, splitPart, type Piece } from './pieces';

import type { Machine } from '../model/machine-file';
import type { Act } from './act';

// Units of the stage in one metre of the crane, which stands 30 cm tall.
const SCALE = 16;

// Where the design has its moving parts, in metres. The rope runs from the drum over the rear
// pulley and the tip pulley down to the hook, 12 mm from each of the three axes.
const DRUM = new Vector3(-0.045, 0.08, 0);

const REAR = new Vector3(-0.045, 0.25, 0);

const TIP = new Vector3(0.19, 0.25, 0);

const ROPE_X = 0.202;

const PITCH = 0.012;

/** Where the rope ends in the block that holds the hook. */
const BLOCK_Y = 0.155;

/** The parts apart from each other: metres from their seat, and the second at which each one starts to go there. */
const layout: Record<string, { gap: [number, number, number]; from: number }> = {
    base: { gap: [0, 0, 0], from: 0 },
    tower: { gap: [0, 0.034, 0], from: 0 },
    jib: { gap: [0, 0.08, 0], from: 0.3 },
    rearpulley: { gap: [-0.03, 0.128, 0], from: 0.75 },
    tippulley: { gap: [0.03, 0.128, 0], from: 0.9 },
    drum: { gap: [-0.085, 0.02, 0.01], from: 0.7 },
    crank: { gap: [-0.085, 0.02, 0.085], from: 1.05 },
    pawl: { gap: [-0.05, 0.06, -0.06], from: 1.15 },
    block: { gap: [0.035, 0.03, 0], from: 1.75 },
    hook: { gap: [0.035, -0.012, 0], from: 1.75 },
};

const SEAT = 1.15;

const ARRIVE = 1.5,
    HOVER = 3.35,
    GATHER = 3.4,
    THREAD = GATHER + 1.55,
    RUN = GATHER + 2.9,
    LEAVE = RUN + 9.6,
    END = LEAVE + 1.3;

/** The first show starts with the finished crane, which comes apart once. */
const OPENING = -1.9;

const slew: Keys = [
    [0.1, 0],
    [3.1, -0.58],
    [4.5, -0.58],
    [8.2, 0.42],
    [9.6, 0],
];

/** Metres that the winch pulls the hook up. */
const lift: Keys = [
    [0.4, 0],
    [2.6, 0.05],
    [3.3, 0.05],
    [5.6, -0.045],
    [6.4, -0.045],
    [8.8, 0],
];

function stageRope(rope: Piece) {

    const up = new Plane(new Vector3(0, -1, 0), 0);

    const along = new Plane(new Vector3(-1, 0, 0), 0);

    rope.clip([up, along]);

    /** 0 is no rope at all, 1 the first half up to the rear pulley and across to the tip. */
    return (x: number, floor: number) => {

        const rise = part(x, 0, 0.45);

        const run = part(x, 0.45, 0.55);

        // The planes are in units of the stage, and the crane looks along X while its rope is laid.
        up.constant = floor + (rise < 1 ? 0.078 + (0.25 - 0.078) * rise : 0.4) * SCALE;
        along.constant = (run <= 0 ? -0.04 : -0.045 + (0.6 - -0.045) * run) * SCALE;
        rope.fade(x > 0 ? 1 : 0);
    };
}

export function createCrane({ parts }: Machine, surfaces: Surfaces): Act {

    const group = new Group();

    // Everything that turns with the tower.
    const upper = new Group();

    // The rope below the tip pulley and what hangs on it.
    const pendulum = new Group();

    const rope = parts.find(({ id }) => id === 'rope');

    if (!rope) throw new Error('The crane has no rope.');

    // The design has one rigid rope. Its lower end has to grow and shrink with the winch.
    const [block, line] = splitPart(rope, 'block', (x, y) => x > 0.185 && y < BLOCK_Y + 0.0002);

    const [drop, laid] = splitPart(line, 'drop', (x, y) => x > ROPE_X - 0.0015 && y < TIP.y + 0.0002);

    const pieces = [...parts.filter((each) => each !== rope), block, drop, laid].map((each, order) => createPiece(each, order, surfaces));

    const piece = Object.fromEntries(pieces.map((each) => [each.id, each]));

    group.scale.setScalar(SCALE);
    group.add(piece.base.group, upper);
    pendulum.position.set(ROPE_X, TIP.y, 0);

    for (const { id, group: own } of pieces) {

        if (id === 'base') continue;

        if (id === 'drop' || id === 'block' || id === 'hook') pendulum.add(own);
        else upper.add(own);
    }

    upper.add(pendulum);

    // Parts that spin turn around their own axis, so the mesh moves away from the group's origin.
    const axes: Record<string, Vector3> = { drum: DRUM, crank: DRUM, rearpulley: REAR, tippulley: TIP };

    for (const [id, axis] of Object.entries(axes)) for (const child of piece[id].group.children) child.position.copy(axis).negate();

    // The top of the drop is where it stretches from.
    for (const child of piece.drop.group.children) child.position.set(-ROPE_X, -TIP.y, 0);

    for (const id of ['block', 'hook']) for (const child of piece[id].group.children) child.position.set(-ROPE_X, -TIP.y, 0);

    const lay = stageRope(piece.rope);

    const swing = swingOf((time) => at(slew, time), LEAVE - RUN, { period: 1.5, damping: 0.75, reach: 0.55 });

    /** `away` is 0 for a part in its seat, 1 for a part beside the others and more on its way in or out. */
    function place(id: string, away: number, opacity: number) {

        const { gap } = layout[id];

        const own = piece[id];

        own.fade(opacity);
        own.group.position.set(gap[0] * away, gap[1] * away, gap[2] * away);

        if (axes[id]) own.group.position.add(axes[id]);
    }

    function gather(time: number) {

        for (const [id, { from }] of Object.entries(layout)) place(id, 1 - settle(part(time, GATHER + from, SEAT)), 1);

        const threaded = glide(part(time, THREAD, 0.95));

        const lowered = glide(part(time, THREAD + 0.75, 0.6));

        lay(threaded, 0);
        piece.drop.fade(lowered > 0 ? 1 : 0);
        piece.drop.group.scale.y = Math.max(lowered, 0.001);
    }

    function run(time: number) {

        const raised = at(lift, time);

        const angle = raised / PITCH;

        upper.rotation.y = at(slew, time);

        for (const id of Object.keys(axes)) piece[id].group.rotation.z = angle;

        const length = TIP.y - BLOCK_Y;

        piece.drop.group.scale.y = (length - raised) / length;
        piece.block.group.position.y += raised;
        piece.hook.group.position.y += raised;

        const i = Math.min(swing.out.length - 1, Math.round(Math.max(0, time) * SWING_RATE));

        pendulum.rotation.set(swing.back[i], 0, swing.out[i]);
    }

    function pose(time: number) {

        run(0);

        if (time < 0) {

            // Apart, from the outermost part to the innermost, after a moment of rest.
            const start = OPENING + 0.35;

            for (const [id, { from }] of Object.entries(layout)) place(id, glide(part(time, start + (1.75 - from) * 0.22, 1.1)), 1);

            const drawn = 1 - glide(part(time, start - 0.1, 0.5));

            lay(drawn, 0);
            piece.drop.fade(drawn > 0.4 ? 1 : 0);
            piece.drop.group.scale.y = Math.max(0.001, part(drawn, 0.4, 0.6));
        } else if (time < GATHER) {

            for (const [id, { from }] of Object.entries(layout)) {

                const x = part(time, ARRIVE + from * 0.4, 1.1);

                place(id, 1 + 1.4 * (1 - settle(x)), part(x, 0, 0.35));

                // The base has no way to go, so it rises out of the floor.
                if (id === 'base') piece.base.group.position.y = -0.012 * (1 - settle(x));
            }

            lay(0, 0);
            piece.drop.fade(0);
        } else if (time < RUN) {

            gather(time);
        } else {

            gather(RUN);
            run(time - RUN);

            if (time > LEAVE) {

                for (const [id, { from }] of Object.entries(layout)) {

                    const x = glide(part(time, LEAVE + (1.75 - from) * 0.16, 0.85));

                    place(id, x * 2, 1 - part(x, 0.35, 0.6));
                }

                const x = part(time, LEAVE, 0.3);

                piece.rope.fade(1 - x);
                piece.drop.fade(1 - x);
            }
        }
    }

    return {
        group,
        duration: END,
        opening: OPENING,
        resume: HOVER,
        whole: RUN,
        pose,
        view: (time) => {

            // Wide while the parts stand apart, close once they are together.
            const wide = time < 0 ? glide(part(time, OPENING + 0.35, 1.5)) : 1 - glide(part(time, GATHER, 2.8));

            const away = glide(part(time, LEAVE, 1.3));

            const open = Math.max(wide, away);

            return { turn: 0.5 + 0.16 * open, height: 0.36 - 0.05 * open, span: 6.5 + 1.55 * open, target: [0.62, 2.28 + 0.62 * open, 0] };
        },
        ground: () => [0, 0],
        note: (time) => {

            const count = Object.keys(layout).length;

            const seated = Object.values(layout).filter(({ from }) => (time < 0 ? time < OPENING + 0.6 + (1.75 - from) * 0.22 : time > GATHER + from + 0.45)).length;

            return { text: (seated === count ? '' : seated + ' / ') + count + ' parts' };
        },
        setDark: () => {},
        dispose: () => pieces.forEach((each) => each.dispose()),
    };
}
