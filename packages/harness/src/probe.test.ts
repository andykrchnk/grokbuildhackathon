import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { TestPlanZod, type CompiledDesign, type DesignSource, type MeshData, type Part, type SimulationFrame, type TestPlan } from '@repo/types';

import { $$experiment, $$harness } from './index.ts';

const at = (x = 0, y = 0, z = 0) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } });

const cube: MeshData = {
    vertices: [-0.02, 0.02].flatMap((x) => [-0.02, 0.02].flatMap((y) => [-0.02, 0.02].map((z) => ({ x, y, z })))),
    triangles: [
        [0, 1, 3, 2],
        [4, 6, 7, 5],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 2, 6, 4],
        [1, 5, 7, 3],
    ].flatMap(([a, b, c, d]): [number, number, number][] => [
        [a, b, c],
        [a, c, d],
    ]),
};

const part = (id: string, x: number, z = 0, motion: Part['motion'] = 'dynamic'): Part => ({
    id,
    name: id,
    motion,
    mesh: cube,
    transform: at(x, 0.3, z),
    material: { name: 'Steel', density: 7850, friction: 0.5 },
    colliders: [{ type: 'mesh', mesh: cube }],
});

const hinge = { type: 'revolute', partA: 'stand', axis: { x: 0, y: 0, z: 1 }, frameB: at() } as const;

/** A motor on a stand that turns a crank about z, and a loose cube beside it. A new object each time, as for a changed design. */
const machine = (): CompiledDesign => ({
    assembly: { name: 'Machine', groups: [{ name: 'Parts', components: ['stand', 'crank', 'load'].map((id) => ({ id, name: id, material: 'Steel' })) }] },
    parts: [part('stand', 0, 0.1, 'fixed'), part('crank', 0), part('load', 1)],
    joints: [{ ...hinge, id: 'drive', partB: 'crank', frameA: at(0, 0, -0.1), motor: { targetVelocity: 7, maxTorque: 2 } }],
});

const source: DesignSource = {
    design: "import { makeBox } from 'replicad';\nexport function design() { const stand = makeBox([-20, -20, -20], [20, 20, 20]), crank = stand.clone(), load = stand.clone(); return { stand, crank, load }; }",
    assembly: { version: 1, name: 'Machine', parts: machine().parts.map(({ mesh: _, colliders: __, ...item }) => ({ ...item, geometry: item.id })), joints: machine().joints },
};

const plan = TestPlanZod.parse({
    seconds: 1,
    part: 'load',
    axis: 'z',
    driver: 'crank',
    checks: [{ metric: 'turns', operator: 'atLeast', target: 0.5 }],
    unsupported: [],
});

/** Creates experiments, and counts the simulations this process starts from now on. */
async function setup(t: TestContext) {

    const root = await mkdtemp(join(tmpdir(), 'probe-'));

    const { spawn } = childProcess;

    let started = 0;

    childProcess.spawn = ((file: string, args: string[], options: object) => {

        if (args.some((arg) => arg.endsWith('simulation-worker.ts'))) started++;

        return spawn(file, args, options);
    }) as typeof spawn;

    syncBuiltinESMExports();

    t.after(async () => {

        childProcess.spawn = spawn;
        syncBuiltinESMExports();
        await rm(root, { recursive: true, force: true });
    });

    async function create(tests?: TestPlan, gravity = 9.81) {

        const target = { root, experimentId: crypto.randomUUID(), runtime: null };

        const environment = { gravity: { x: 0, y: -gravity, z: 0 }, objects: [] };

        await $$experiment.create(target, { task: { requirements: 'A crank that turns' }, environment, objectives: [] });

        if (tests) await $$experiment.freeze(target, tests);

        return target;
    }

    return { create, started: () => started };
}

const values = (metrics: readonly { metric: string; value: number }[]) => Object.fromEntries(metrics.map(({ metric, value }) => [metric, value]));

test('looking, measuring and measuring again take one simulation', async (t) => {

    const { create, started } = await setup(t);

    const target = await create();

    const design = machine();

    const input = { seconds: 1, part: 'crank', driver: 'crank' };

    const first = await $$harness.probe(target, design, input);

    const second = await $$harness.probe(target, design, input);

    assert.equal(started(), 1);
    assert.deepEqual(second, first);

    // What the first call measured is not in the result of the second one twice.
    assert.equal(second.simulation.frames.at(-1)!.measurements.filter(({ metric }) => metric === 'turns').length, 1);
    assert.equal(second.note, undefined);

    // The same as a new calculation, down to the last digit.
    const fresh = await $$harness.probe(target, machine(), input);

    assert.equal(started(), 2);
    assert.deepEqual(fresh, first);

    // Another question about the same motion, measured from scratch.
    const other = await $$harness.probe(target, design, { ...input, driver: null, axis: 'x' });

    assert.equal(values(other.metrics).turns, undefined);
    assert.equal(first.simulation.frames.length, 121);
});

test('another design, duration, part or environment is calculated anew', async (t) => {

    const { create, started } = await setup(t);

    const target = await create();

    const design = machine();

    const look = (seconds: number, part?: string) => $$harness.probe(target, design, { seconds, part });

    await look(1);
    await look(1.5);
    await look(1, 'load');
    assert.equal(started(), 3);
    await look(1);
    await look(1.5);
    await look(1, 'load');
    assert.equal(started(), 3);

    const moon = await create(undefined, 1.6);

    const drop = async (where: typeof target) => (await $$harness.probe(where, design, { seconds: 1, part: 'load' })).motion.find((item) => item.part === 'load')!.movedMm;

    const [low, high] = [await drop(moon), await drop(target)];

    assert.ok(low < high / 3, low + ' and ' + high);
    assert.equal(started(), 4);

    // Three results stay for each design. The one on the moon pushed out the oldest of the others.
    await look(1.5);
    assert.equal(started(), 4);
    await look(1);
    assert.equal(started(), 5);
});

test('the version simulated last keeps its results, an older one does not', async (t) => {

    const { create, started } = await setup(t);

    const target = await create();

    const [before, after] = [machine(), machine()];

    await $$harness.probe(target, before, { seconds: 1 });
    await $$harness.probe(target, after, { seconds: 1 });
    await $$harness.probe(target, after, { seconds: 1 });
    assert.equal(started(), 2);

    await $$harness.probe(target, before, { seconds: 1 });
    assert.equal(started(), 3);
});

test('the final test uses the simulation the agent just asked for and judges it by the checks of now', async (t) => {

    const { create, started } = await setup(t);

    const target = await create(plan);

    const design = machine();

    const { simulation: config } = (await $$experiment.get(target)).task;

    // The same settings, although the agent named the part and the time itself.
    await $$harness.probe(target, design, { seconds: 1, part: 'load', driver: 'crank' });

    const probed = await $$harness.probe(target, design);

    assert.equal(probed.evaluation?.passed, true);
    assert.equal(started(), 1);

    const shown: SimulationFrame[] = [];

    const watch = () => async (frame: SimulationFrame) => void shown.push(frame);

    const iteration = await $$harness.runIteration(target, config!, { source, design, live: watch });

    assert.equal(started(), 1);
    assert.deepEqual(iteration.evaluation, probed.evaluation);

    // The user sees the motion all the same, and what is saved is complete and measured once.
    const reused = shown.splice(0);

    const replay = await $$experiment.replay(target, iteration.id);

    assert.deepEqual(replay, probed.simulation);

    const again = await $$harness.runIteration(target, config!, { source, design: machine(), live: watch });

    assert.equal(started(), 2);
    assert.deepEqual(reused, shown);
    assert.deepEqual(again.evaluation, iteration.evaluation);

    // The user asks for more meanwhile. The motion is the same, the verdict is not.
    await $$harness.probe(target, design);

    const before = started();

    await $$experiment.freezeChecks(target, 1, {
        said: ['two turns'],
        tests: { ...plan, checks: [{ metric: 'turns', operator: 'atLeast', target: 2 }] },
    });

    const judged = await $$harness.runIteration(target, config!, { source, design });

    assert.equal(started(), before);
    assert.equal(judged.evaluation.passed, false);
    assert.equal(judged.checkSet, 2);
});

test('a simulation that failed or was stopped is not kept', async (t) => {

    const { create, started } = await setup(t);

    const target = await create();

    const broken = machine();

    // Nothing can turn between two parts that are glued together.
    for (const joint of [
        { type: 'fixed', id: 'glue', partA: 'crank', partB: 'load', frameA: at(1), frameB: at() } as const,
        { ...hinge, id: 'slip', partA: 'crank', partB: 'load', frameA: at(1) },
    ])
        broken.joints.push(joint);

    for (const expected of [1, 2]) {

        await assert.rejects($$harness.probe(target, broken, { seconds: 1 }), /slip cannot move/);
        assert.equal(started(), expected);
    }

    const design = machine();

    const stop = new AbortController();

    const stopped = $$harness.probe(target, design, { seconds: 15 }, stop.signal);

    setTimeout(() => stop.abort(new Error('stopped')), 50);
    await assert.rejects(stopped, /stopped/);

    const { simulation } = await $$harness.probe(target, design, { seconds: 15 });

    const before = started();

    assert.equal(simulation.frames.length, 1801);

    // A stopped run gets nothing, not even a result that is there.
    await assert.rejects($$harness.probe(target, design, { seconds: 15 }, stop.signal), /stopped/);
    assert.equal(started(), before);
});

test('an agent that names a driver about another axis gets the motion and a note', async (t) => {

    const { create, started } = await setup(t);

    const target = await create();

    const design = machine();

    const ask = (driver: string | null, axis: TestPlan['axis'] = 'x', part = 'load') => $$harness.probe(target, design, { seconds: 1, part, axis, driver });

    const { note, metrics, motion } = await ask('crank');

    assert.equal(
        note,
        'The measured axis is x, but crank turns about z. Nothing was measured along x and no turns were counted. The motion of every part is listed as usual. Leave out the driver to measure load along x, or measure along z to count turns.',
    );
    assert.ok(motion.find((item) => item.part === 'crank')!.peakRotationDeg > 90);

    for (const metric of ['turns', 'travel', 'sweep', 'width']) assert.equal(values(metrics)[metric], undefined, metric);

    // Following the note costs no second simulation.
    const measured = await ask(null);

    assert.equal(measured.note, undefined);
    assert.ok(values(measured.metrics).travel < 0.01);
    assert.ok(values((await ask('crank', 'z')).metrics).turns > 0.5);
    assert.equal(started(), 1);

    assert.match((await ask('load', 'z', 'crank')).note!, /axis is z, but no motor turns load\. .*to measure crank along z\.$/);
    assert.match((await ask('stand', 'z')).note!, /but stand is a fixed part\. /);

    const tilted = machine();

    tilted.joints = [{ ...hinge, id: 'drive', partB: 'crank', frameA: at(0, 0, -0.1), axis: { x: 0.6, y: 0, z: 0.8 }, motor: { targetVelocity: 7, maxTorque: 2 } }];
    assert.match((await $$harness.probe(target, tilted, { seconds: 0.5, part: 'load', driver: 'crank' })).note!, /crank turns about \(0\.6, 0, 0\.8\)\. .*along z\.$/);

    // A name that does not exist is a mistake to correct, so nothing is calculated for it.
    const before = started();

    await assert.rejects(ask('crnk'), /Missing driver part crnk/);
    assert.equal(started(), before);
});

test('a part that turned about another axis is not taken for one that stood still', async (t) => {

    const target = await (await setup(t)).create();

    const design = machine();

    const ask = (part: string, axis: TestPlan['axis']) => $$harness.probe(target, design, { seconds: 1, part, axis });

    const { note, metrics } = await ask('crank', 'x');

    assert.match(note!, /^crank turned by up to [\d.]+°, but not about the measured axis x\. Its joints turn about z\. The sweep only counts turns about x\.$/);
    assert.ok(values(metrics).sweep < 1);
    assert.ok('travel' in values(metrics));

    assert.equal((await ask('crank', 'z')).note, undefined);
    assert.equal((await ask('load', 'x')).note, undefined);
});

test('a frozen test still refuses a driver without a motor about its axis', async (t) => {

    const { create, started } = await setup(t);

    const target = await create({ ...plan, axis: 'x' });

    const design = machine();

    const { simulation: config } = (await $$experiment.get(target)).task;

    await assert.rejects($$harness.probe(target, design), /Use a dynamic motor-driven crank about x/);
    await assert.rejects($$harness.runIteration(target, config!, { source, design }), /Use a dynamic motor-driven crank about x/);
    assert.deepEqual(await $$experiment.getIterations(target), []);

    // Not even after the agent got its note for the same motion.
    assert.ok((await $$harness.probe(target, design, { seconds: 1, part: 'load', axis: 'x', driver: 'crank' })).note);
    await assert.rejects($$harness.runIteration(target, config!, { source, design }), /Use a dynamic motor-driven crank about x/);
    assert.equal(started(), 1);
});
