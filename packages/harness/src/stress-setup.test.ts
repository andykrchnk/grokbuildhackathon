import { test } from 'node:test';
import assert from 'node:assert/strict';

import { type DesignPreview, type Load, type MeshData, type StressTest } from '@repo/types';

import { $$stressTest } from './index.ts';
import { aluminium, at, block, crane, force, frame, hold, near, type Point, project, still, tube } from './stress-fixture.ts';
import { holdFirmly, suggestStress } from './stress-setup.ts';

const down = (load: Load) => (load.kind === 'force' || load.kind === 'spot' ? -load.force.y : 0);

/** Blocks and wheels with their corners in millimetres, joined at points of the model. */
function machineOf(parts: { id: string; mesh: MeshData; density?: number; fixed?: boolean }[], joints: [string, string, Point, Point?][]) {

    return {
        parts: parts.map(({ id, mesh, density = 2700, fixed }) => ({
            id,
            name: id,
            material: { ...aluminium, density },
            transform: still,
            motion: fixed ? 'fixed' : 'dynamic',
            mesh,
        })),
        joints: joints.map(([partA, partB, [x, y, z], axis], i) => {

            const at = frame(x / 1000, y / 1000, z / 1000);

            return { id: 'joint-' + i, partA, partB, frameA: at, frameB: at, ...(axis ? { type: 'revolute', axis: { x: axis[0], y: axis[1], z: axis[2] } } : { type: 'fixed' }) };
        }),
    } as unknown as DesignPreview;
}

const labels = ({ holds, loads }: Pick<StressTest, 'holds' | 'loads'>) => [holds.map(({ label }) => label), loads.map(({ label }) => label)];

test('a first test follows from how the part is joined', async (t) => {

    const target = await project(t);

    const arm = await $$stressTest.suggest(target, 'arm');

    // The grade is left to the material, so that the test follows when that changes.
    assert.equal(arm.grade, undefined);
    assert.equal(arm.needsGrade, false);
    assert.deepEqual(
        arm.holds.map(({ label, kind, on }) => [label, kind, on[0].y]),
        [['Held by Stand', 'fixed', 0]],
    );

    const [weight, motor, push] = arm.loads;

    assert.match(weight.label!, /^Weight of Load, 10.8 g × 3$/);
    assert.ok(weight.kind === 'force' && weight.force.y < 0 && weight.on[0].x === 150);
    near(weight.kind === 'force' ? -weight.force.y : 0, 0.004 * 2.7 * 9.81 * 3, 0.01);
    assert.ok(motor.kind === 'torque' && motor.torque.x === 0.2);
    assert.deepEqual(arm.gravity, { x: 0, y: -9.81, z: 0 });

    // The arm sticks out, so a hand presses its end down. The stand is upright, so it is pushed over.
    assert.deepEqual([push.label, push.kind === 'force' && push.force, push.on], ['Push of a hand', { x: 0, y: -50, z: 0 }, weight.on]);

    const stand = await $$stressTest.suggest(target, 'stand');

    assert.deepEqual([stand.holds[0].label, stand.holds[0].on[0].y], ['Stands here', 0]);
    assert.ok(stand.loads.some((one) => one.label === 'Push of a hand' && one.kind === 'force' && one.force.y === 0 && Math.abs(one.force.x) + Math.abs(one.force.z) === 50));

    const load = await $$stressTest.suggest(target, 'load');

    assert.equal(load.needsGrade, true);
    assert.equal(load.loads[0].label, 'Push of a hand');

    await assert.rejects($$stressTest.suggest(target, 'nothing'), /stand, arm, load/);
});

test('a thin plate on another part is held at its ends, so that it can bend', () => {

    const base = structuredClone(crane);

    base.parts[1].mesh = block([-100, 0, -40], [100, 3, 40]);
    base.joints![0].frameA.position = { x: 0, y: 0.1, z: 0 };
    base.joints![1].frameA.position = { x: 0.04, y: 0.003, z: 0 };

    const { holds, loads } = suggestStress(base, 'arm');

    assert.deepEqual(
        holds.map(({ label, on }) => [label, Math.abs(on[0].x)]),
        [
            ['Held at one end', 100],
            ['Held at the other end', 100],
        ],
    );
    assert.deepEqual(
        loads.map(({ id, label }) => id + ' ' + label),
        ['load-1 Weight of Load, 10.8 g × 3', 'load-2 Motor of Load', 'load-3 Push of a hand'],
    );
    assert.ok(loads[2].kind === 'spot' && loads[2].on[0].y === 3 && loads[2].force.y === -50);
});

test('a body on wheels is held at its wheels, and a small part presses only where it stands', () => {

    const wheel = (id: string, x: number) => ({ id, name: id, material: aluminium, transform: frame(x, 0.02, 0), motion: 'dynamic', mesh: block([-20, -20, 40], [20, 20, 50]) });

    const car = {
        parts: [
            { id: 'body', name: 'Body', material: aluminium, transform: frame(0, 0.03, 0), motion: 'dynamic', mesh: block([-100, 0, -40], [100, 30, 40]) },
            wheel('front', 0.08),
            wheel('rear', -0.08),
            { id: 'box', name: 'Box', material: aluminium, transform: frame(0.05, 0.06, 0), motion: 'dynamic', mesh: block([-10, 0, -10], [10, 20, 10]) },
        ],
        joints: [
            { id: 'a', type: 'revolute', partA: 'body', partB: 'front', frameA: frame(0.08, -0.01, 0.04), frameB: frame(0, 0, 0.04), axis: { x: 0, y: 0, z: 1 } },
            { id: 'b', type: 'revolute', partA: 'body', partB: 'rear', frameA: frame(-0.08, -0.01, 0.04), frameB: frame(0, 0, 0.04), axis: { x: 0, y: 0, z: 1 } },
            { id: 'c', type: 'fixed', partA: 'body', partB: 'box', frameA: frame(0.05, 0.03, 0), frameB: still },
        ],
    } as unknown as DesignPreview;

    const { holds, loads } = suggestStress(car, 'body');

    assert.deepEqual(
        holds.map(({ label }) => label),
        // Both wheels sit on the same side of this body, which is held once.
        ['Held by front and 1 more'],
    );

    const [box] = loads;

    assert.match(box.label ?? '', /^Weight of Box/);
    assert.ok(box.kind === 'spot' && Math.abs(box.radiusMm - 10) < 0.1 && Math.abs(box.on[0].x - 50) < 0.1 && Math.abs(box.on[0].y - 30) < 0.1);

    const front = suggestStress(car, 'front');

    const [ground, ...others] = front.loads;

    // The ground carries half of the car, and the hand of somebody who leans on it.
    assert.deepEqual([front.holds.map(({ label }) => label), ground.label, others], [['Held by Body'], 'Push of the ground', []]);
    assert.ok(ground.kind === 'force' && ground.force.y > 50 && ground.force.y < 80 && ground.on[0].y === -20);

    // Bolted to the ground somewhere else, the wheel carries nothing.
    const parked = { ...car, parts: car.parts.map((part) => (part.id === 'body' ? { ...part, motion: 'fixed' as const } : part)) };

    assert.equal(suggestStress(parked, 'front').loads[0].label, 'Push of a hand');
});

test('parts in a loop carry only what hangs on them', () => {

    // A crank and a rocker on one base, with a coupler of 27 g between them.
    const linkage = machineOf(
        [
            { id: 'base', mesh: block([0, -20, 0], [200, 0, 20]), fixed: true },
            { id: 'crank', mesh: block([20, 0, 0], [30, 80, 10]) },
            { id: 'rocker', mesh: block([170, 0, 0], [180, 80, 10]) },
            { id: 'coupler', mesh: block([20, 80, 0], [120, 90, 10]) },
        ],
        [['base', 'crank', [25, 0, 5], [0, 0, 1]], ['base', 'rocker', [175, 0, 5], [0, 0, 1]], ['crank', 'coupler', [25, 80, 5], [0, 0, 1]], ['coupler', 'rocker', [175, 80, 5], [0, 0, 1]]], // prettier-ignore
    );

    assert.deepEqual(labels(suggestStress(linkage, 'crank')), [['Held by base'], ['Share of coupler, 13.5 g × 3', 'Push of a hand']]);

    // All three hang on the base once, half on each hinge.
    const { loads } = suggestStress(linkage, 'base');

    near(down(loads[0]) + down(loads[1]), 0.0702 * 9.81 * 3, 0.01);
});

test('of two parts that are bolted down, the heavier one holds the other', () => {

    const lamp = machineOf(
        [
            { id: 'wall', mesh: block([-100, -200, -200], [0, 200, 200]), fixed: true },
            { id: 'bracket', mesh: block([0, -5, -10], [150, 5, 10]), fixed: true },
            { id: 'lamp', mesh: block([130, -35, -10], [150, -5, 10]) },
        ],
        [['wall', 'bracket', [0, 0, 0]], ['bracket', 'lamp', [140, -5, 0]]], // prettier-ignore
    );

    assert.deepEqual(labels(suggestStress(lamp, 'bracket')), [['Held by wall'], ['Weight of lamp, 32.4 g × 3', 'Push of a hand']]);
    assert.deepEqual(labels(suggestStress(lamp, 'wall')), [['Stands here'], ['Push of a hand']]);
});

test('the ground reaches a frame through its wheels, however heavy they are', async () => {

    const wheels = [-1, 1].map((side) => {

        const { vertices, triangles } = tube(30, 20);

        return { id: side < 0 ? 'left' : 'right', mesh: { vertices: vertices.map(({ x, y, z }) => ({ x, y, z: z + side * 0.1 - 0.01 })), triangles }, density: 7850 };
    });

    const cart = machineOf(
        [
            { id: 'box', mesh: block([-40, 10, -30], [40, 30, 30]) },
            { id: 'axle', mesh: block([-5, -5, -90], [5, 10, 90]), density: 900 },
            ...wheels,
            // Something else that is bolted down nearby does not hold the cart.
            { id: 'ramp', mesh: block([300, -30, 0], [400, 0, 100]), fixed: true },
        ],
        [['box', 'axle', [0, 10, 0]], ['axle', 'left', [0, 0, -90], [0, 0, 1]], ['axle', 'right', [0, 0, 90], [0, 0, 1]]], // prettier-ignore
    );

    const axle = suggestStress(cart, 'axle');

    assert.deepEqual(labels(axle), [
        ['Held by left', 'Held by right'],
        ['Weight of box, 259 g × 3', 'Push of a hand'],
    ]);

    const left = suggestStress(cart, 'left');

    assert.deepEqual(labels(left), [['Held by axle'], ['Push of the ground']]);

    // A wheel without a hole is held at its side, because the ground needs the tread.
    assert.ok(Math.abs(left.holds[0].on[0].z + 90) < 0.01);

    // A leg between the frame and its wheel passes the push of the ground on.
    const trike = machineOf(
        [
            { id: 'seat', mesh: block([-60, 100, -60], [60, 120, 60]) },
            ...[-1, 1].flatMap((side) => [
                { id: 'leg ' + side, mesh: block([side * 50 - 5, 0, -5], [side * 50 + 5, 100, 5]) },
                { id: 'foot ' + side, mesh: block([side * 50 - 15, -10, -15], [side * 50 + 15, 0, 15]) },
            ]),
        ],
        [-1, 1].flatMap((side): [string, string, Point][] => [['seat', 'leg ' + side, [side * 50, 100, 0]], ['leg ' + side, 'foot ' + side, [side * 50, 0, 0]]]), // prettier-ignore
    );

    const leg = suggestStress(trike, 'leg 1');

    assert.deepEqual(labels(leg), [['Held by seat'], ['Push of the ground on foot 1']]);
    assert.ok(down(leg.loads[0]) < -50);
});

test('a thin plate is held at two ends that carry nothing else', () => {

    const plate = { id: 'shelf', mesh: block([-100, 0, -40], [100, 3, 40]) };

    const alone = suggestStress(machineOf([plate], []), 'shelf');

    assert.deepEqual(
        alone.holds.map(({ on }) => Math.abs(on[0].x)),
        [100, 100],
    );

    const shelf = machineOf(
        [{ id: 'foot', mesh: block([-60, -40, -30], [60, 0, 30]), fixed: true }, plate, { id: 'hook', mesh: block([100, -10, -5], [110, 3, 5]) }],
        [['foot', 'shelf', [0, 0, 0]], ['shelf', 'hook', [100, 1.5, 0]]], // prettier-ignore
    );

    const { holds, loads } = suggestStress(shelf, 'shelf');

    assert.deepEqual(
        holds.map(({ on }) => Math.abs(on[0].z)),
        [40, 40],
    );
    assert.equal(loads[0].on[0].x, 100);
});

test('legs under one face hold it once, so that something is left to push on', async () => {

    const spots = [-1, 1].flatMap((x) => [-1, 1].map((z) => [x, z] as const));

    const table = (thick: number) =>
        machineOf(
            [
                { id: 'top', mesh: block([-200, 300, -120], [200, 300 + thick, 120]) },
                ...spots.map(([x, z], i) => ({ id: 'leg ' + i, mesh: block([x * 180 - 12, 0, z * 100 - 12], [x * 180 + 12, 300, z * 100 + 12]) })),
            ],
            spots.map(([x, z], i): [string, string, Point] => ['top', 'leg ' + i, [x * 180, 300, z * 100]]),
        );

    const thick = suggestStress(table(60), 'top');

    assert.deepEqual(labels(thick), [['Held by leg 0 and 3 more'], ['Push of a hand']]);
    assert.equal(thick.holds[0].on[0].y, 300);

    // Held all over from below, a thin plate could not bend and would pass every test.
    const thin = suggestStress(table(3), 'top');

    assert.deepEqual(labels(thin), [['Held at one end', 'Held at the other end'], ['Push of a hand']]);
    assert.deepEqual(
        thin.holds.map(({ on }) => Math.abs(on[0].x)),
        [200, 200],
    );
    assert.ok(thin.loads[0].on[0].y === 303 && down(thin.loads[0]) === 50);
});

test('wheels beside a body hold its sides, however close they are to its top', () => {

    const car = machineOf(
        [
            { id: 'body', mesh: block([-140, 22, -48], [140, 48, 48]) },
            ...[-1, 1].flatMap((x) => [-1, 1].map((z) => ({ id: 'wheel ' + x + ' ' + z, mesh: block([x * 100 - 40, 1, z * 72 - 12], [x * 100 + 40, 81, z * 72 + 12]) }))),
        ],
        [-1, 1].flatMap((x) => [-1, 1].map((z): [string, string, Point, Point] => ['body', 'wheel ' + x + ' ' + z, [x * 100, 41, z * 72], [0, 0, 1]])),
    );

    const { holds } = suggestStress(car, 'body');

    assert.deepEqual(
        holds.map(({ label, on }) => [label, on[0].z]),
        [
            ['Held by wheel -1 -1 and 1 more', -48],
            ['Held by wheel -1 1 and 1 more', 48],
        ],
    );
});

test('a wide roller is held at its side, and a part with a single surface is refused', () => {

    for (const width of [20, 60, 100]) {

        const roller = machineOf(
            [
                { id: 'frame', mesh: block([-100, 40, -60], [100, 60, 60]) },
                { id: 'roller', mesh: tube(30, width) },
                { id: 'skid', mesh: block([80, -30, -10], [100, 40, 10]) },
            ],
            [['frame', 'roller', [0, 0, width / 2], [0, 0, 1]], ['frame', 'skid', [90, 40, 0]]], // prettier-ignore
        );

        const { holds, loads } = suggestStress(roller, 'roller');

        assert.deepEqual([holds[0].label, loads[0].label], ['Held by frame', 'Push of the ground']);
        assert.ok(
            [0, width].some((z) => Math.abs(holds[0].on[0].z - z) < 0.01),
            JSON.stringify(holds),
        );
    }

    // The mesher gives a ball one face whose triangles share their points.
    const [rings, sides] = [24, 32];

    const ball: MeshData = {
        vertices: Array.from({ length: (rings + 1) * sides }, (_, i) => {

            const [tilt, turn] = [(Math.floor(i / sides) / rings) * Math.PI, ((i % sides) / sides) * 2 * Math.PI];

            return { x: 0.02 * Math.sin(tilt) * Math.cos(turn), y: 0.02 * Math.cos(tilt), z: 0.02 * Math.sin(tilt) * Math.sin(turn) };
        }),
        triangles: Array.from({ length: rings * sides }, (_, i) => {

            const right = i - (i % sides) + ((i + 1) % sides);

            return [
                [i, right, i + sides],
                [right, right + sides, i + sides],
            ] as MeshData['triangles'];
        }).flat(),
    };

    assert.throws(() => suggestStress(machineOf([{ id: 'ball', mesh: ball }], []), 'ball'), /ball has a single surface/);
});

test('points that miss the part a little are put on it, and the rest is left to the test', async (t) => {

    const target = await project(t);

    const setup: StressTest = {
        id: 'mine',
        name: 'Mine',
        partId: 'arm',
        requiredSafety: 2,
        holds: [hold([-13, 5, 0])],
        loads: [{ ...force([150, 5, 0], [0, -20, 0]), label: 'Rope' } as Load, { ...force([75, 14, 0], [0, -20, 0]), id: 'hand', label: 'Hand' } as Load],
    };

    const { test: settled, notes } = $$stressTest.settle(setup, crane);

    assert.deepEqual(notes, [
        'Hold 1 points at (-13, 5, 0), 3 mm off the part. It was moved to its left face at (-10, 5, 0).',
        '“Hand” points at (75, 14, 0), 4 mm off the part. It was moved to its top face at (75, 10, 0).',
    ]);
    assert.deepEqual([settled.holds[0].on, settled.loads[0], settled.loads[1].on], [[at([-10, 5, 0])], setup.loads[0], [at([75, 10, 0])]]);
    assert.deepEqual(setup.holds[0].on, [at([-13, 5, 0])]);
    assert.ok((await $$stressTest.run(target, settled)).report.figures.peakMPa > 0);

    const lost = { ...setup, holds: [hold([-40, 5, 0])] };

    assert.deepEqual($$stressTest.settle(lost, crane).test.holds, lost.holds);
    await assert.rejects($$stressTest.run(target, lost), /30 mm away from the part/);
});

test('a part that is free to move gets the support that the app would suggest', async (t) => {

    const target = await project(t);

    const push = force([150, 5, 0], [0, -20, 0]);

    const setup = (holds: StressTest['holds'], loads = [push]): StressTest => ({ id: 'mine', name: 'Mine', partId: 'arm', requiredSafety: 2, holds, loads });

    const refused = (test: StressTest) =>
        $$stressTest.run(target, test).then(
            () => assert.fail('It ran'),
            (error: unknown) => error,
        );

    // The end may slide up and down, and the arm rests on a stand that is not named.
    const sliding = setup([{ ...hold([-10, 5, 0], 'slides'), label: 'Wall' }]);

    const error = await refused(sliding);

    const held = await $$stressTest.hold(target, sliding, error);

    assert.match(held!.note, /^Nothing stops the part from sliding .* with these holds, so “Held by Stand” was added\.$/);
    assert.deepEqual(
        held!.test.holds.map(({ id, kind }) => [id, kind]),
        [
            ['hold', 'slides'],
            ['added-1', 'fixed'],
        ],
    );
    assert.ok((await $$stressTest.run(target, held!.test)).report.figures.peakMPa > 0);

    // The face it slides on is the one that is bolted in the model.
    const known = setup([hold([75, 0, 0], 'slides')], [force([150, 5, 0], [20, 0, 0])]);

    const firm = await $$stressTest.hold(target, known, await refused(known));

    assert.match(firm!.note, /so the hold counts as bolted\.$/);
    assert.deepEqual([firm!.test.holds.length, firm!.test.holds[0].kind], [1, 'fixed']);

    // One bolted hold is enough. The other support of the app may be the one that the test leaves out.
    const both = holdFirmly(
        crane.parts.find(({ id }) => id === 'arm')!,
        known,
        [hold([75, 0, 0]), { ...hold([-10, 5, 0]), label: 'Held by Post' }],
    );

    assert.deepEqual([both!.note, both!.test.holds.map(({ kind }) => kind)], ['the hold counts as bolted.', ['fixed']]);

    // Something pushes on that face. A firmer hold elsewhere would make the arm look stronger than it is, so the refusal stands.
    const loaded = setup([{ ...hold([-10, 5, 0], 'slides'), label: 'Wall' }], [force([75, 0, 0], [0, 20, 0])]);

    assert.equal(await $$stressTest.hold(target, loaded, await refused(loaded)), undefined);
    // So it does for any other reason.
    assert.equal(await $$stressTest.hold(target, sliding, new Error('Out of memory')), undefined);
    assert.equal(await $$stressTest.hold(target, sliding, await refused(setup([hold([-40, 5, 0])]))), undefined);
});
