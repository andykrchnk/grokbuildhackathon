import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, spyOn, test } from 'bun:test';

import { $$experiment, $$harness, $$stressTest } from '@repo/harness';
import { DesignPreviewZod, grades, type AgentEvent, type DesignPreview, type ExperimentEvent, type SimulationFrame, type StressRecord } from '@repo/types';

import { createDesignTools } from './design-tools.ts';
import { appRouter, createContext } from './index.ts';
import { createRoom } from './room.ts';
import { createFakeDb } from './test-db.ts';

// Builds and simulates the reference wheel with the real CAD runner and physics engine.
process.env.CAD_RUNTIME ??= 'process';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const root = await mkdtemp(join(tmpdir(), 'design-tools-'));

afterAll(() => rm(root, { recursive: true, force: true }));

async function setup() {

    const workspace = await mkdtemp(join(root, 'workspace-'));

    await writeFile(join(workspace, 'design.ts'), await readFile(new URL('design.ts', reference), 'utf8'));
    await writeFile(join(workspace, 'assembly.json'), await readFile(new URL('assembly.json', reference), 'utf8'));

    const events: ExperimentEvent[] = [];

    const experimentId = crypto.randomUUID();

    const target = { root, experimentId, emit: (event: ExperimentEvent) => void events.push(event) };

    await $$experiment.create(target, { task: { requirements: 'Spin a wheel' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

    const published: DesignPreview[] = [];

    const played: SimulationFrame[] = [];

    const tools = createDesignTools({
        target,
        workspace,
        compile: $$harness.createSandbox().compile,
        publish: (model) => void published.push(model),
        play: (model) => {

            published.push(model);

            return async (frame) => void played.push(frame);
        },
        exclusive: (change) => change(),
    });

    const call = (name: string, input: unknown, signal = new AbortController().signal) => tools.find((tool) => tool.name === name)!.run(input, signal);

    const files = () => readdir(join(root, experimentId));

    /** The stress tests on disk. The experiment has no saved model yet, as in the first run of a design. */
    const stressTests = async (): Promise<StressRecord[]> =>
        (await files()).includes('stress.json') ? JSON.parse(await readFile(join(root, experimentId, 'stress.json'), 'utf8')).tests : [];

    return { workspace, events, published, played, call, target, files, stressTests };
}

test('check_design compiles the draft, refreshes the viewport and lists parts', async () => {

    const { call, published } = await setup();

    const result = await call('check_design', {});

    expect(result.isError).toBeUndefined();

    const summary = JSON.parse(result.text);

    expect(summary.parts.map((part: { id: string }) => part.id).sort()).toEqual(['axle', 'wheel']);
    expect(summary.parts.every((part: { sizeMm: number[] }) => part.sizeMm.every((value) => value > 0))).toBe(true);
    expect(published).toHaveLength(1);
}, 60000);

test('run_simulation measures motion and plays it in the viewport', async () => {

    const { call, played } = await setup();

    const result = await call('run_simulation', { seconds: 1, part: 'wheel', axis: 'z', driver: null });

    expect(result.isError).toBeUndefined();

    const summary = JSON.parse(result.text);

    expect(summary.seconds).toBe(1);
    expect(summary.motion.map((item: { part: string }) => item.part)).toEqual(['wheel']);
    expect(summary.metrics.some((metric: { metric: string }) => metric.metric === 'sweep')).toBe(true);

    await Bun.sleep(50);
    expect(played.length).toBeGreaterThan(0);
}, 60000);

test('measure_design follows two parts moment by moment and answers others in between', async () => {

    const { call } = await setup();

    const controller = new AbortController();

    const follow = () => call('measure_design', { between: ['axle', 'wheel'], seconds: 0.5 }, controller.signal);

    const real = performance.now.bind(performance);

    let late = 0;

    const clock = spyOn(performance, 'now').mockImplementation(() => real() + late);

    const distance = spyOn($$harness, 'distance');

    const apart = { distanceMm: 1, overlap: false, pointA: [0, 0, 0], pointB: [1, 0, 0] };

    try {

        let answered = 0;

        const before: number[] = [];

        distance.mockImplementation(() => {

            before.push(answered);
            setImmediate(() => answered++);

            return apart;
        });

        expect(JSON.parse((await follow()).text).overTime).toHaveLength(12);
        expect(before).toEqual(Array.from({ length: 12 }, (_, moment) => moment));

        // Parts so detailed that every moment takes three seconds.
        distance.mockClear().mockImplementation(() => {

            late += 3000;

            return apart;
        });

        const slow = await follow();

        expect(slow.isError).toBe(true);
        expect(slow.text).toContain('Leave out seconds');
        expect(distance).toHaveBeenCalledTimes(4);

        // Whoever stops the run does not have to wait for the rest of the motion.
        distance.mockClear().mockImplementation(() => {

            controller.abort(new Error('Stopped by the user'));

            return apart;
        });

        await expect(follow()).rejects.toThrow('Stopped by the user');
        expect(distance).toHaveBeenCalledTimes(1);
    } finally {

        distance.mockRestore();
        clock.mockRestore();
    }
}, 60000);

test('a run that is stopped ends its simulation, whichever tool asked for it', async () => {

    const { call } = await setup();

    let stop = () => {};

    // A simulation that goes on until somebody ends it.
    const probe = spyOn($$harness, 'probe').mockImplementation(async (_context, _design, _input, signal) => {

        if (!signal) throw new Error('Nobody can end this simulation');

        const { promise, reject } = Promise.withResolvers<never>();

        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        stop();

        return promise;
    });

    try {

        for (const [name, input] of [
            ['run_simulation', { seconds: 0.5 }],
            ['view_design', { seconds: 0.5 }],
            ['measure_design', { seconds: 0.5 }],
        ] as const) {

            const controller = new AbortController();

            stop = () => controller.abort(new Error('Stopped by the user'));
            await expect(call(name, input, controller.signal)).rejects.toThrow('Stopped by the user');
        }

        expect(probe).toHaveBeenCalledTimes(3);
    } finally {

        probe.mockRestore();
    }
}, 60000);

test('the engine hears in every run whether it works for the team', async () => {

    const heard: [string, unknown][] = [];

    const stop = () => Promise.reject(new Error('Enough'));

    const design = $$harness.design;

    const spies = [
        spyOn($$harness, 'design').mockImplementation((context, options) => (heard.push(['design', context.isTeam]), design(context, options))),
        spyOn($$harness, 'probe').mockImplementation(({ isTeam }) => (heard.push(['probe', isTeam]), stop())),
        spyOn($$stressTest, 'run').mockImplementation((_, __, options) => (heard.push(['stress', options?.isTeam]), stop())),
    ];

    const files = { design: await readFile(new URL('design.ts', reference), 'utf8'), assembly: await readFile(new URL('assembly.json', reference), 'utf8') };

    try {

        for (const workspace of ['team', `acct:${crypto.randomUUID()}`] as const) {

            const context = createContext(
                await mkdtemp(join(root, 'run-')),
                {
                    hostTools: true,
                    async *run({ role, experimentId, sessionId }, tools = []) {

                        const say = (message: string): AgentEvent => ({
                            type: 'agent.message',
                            message,
                            experimentId,
                            sessionId,
                            eventId: crypto.randomUUID(),
                            timestamp: new Date().toISOString(),
                        });

                        if (role === 'planner') return yield say('{"seconds":1,"part":"wheel","axis":"z","driver":null,"checks":[],"unsupported":[]}');

                        const use = (name: string, input: unknown) => tools.find((tool) => tool.name === name)?.run(input, new AbortController().signal);

                        const edits = [
                            { file: 'design.ts', old_text: '', new_text: files.design },
                            { file: 'assembly.json', old_text: '', new_text: files.assembly },
                        ];

                        await use('apply_edits', { summary: 'Build the wheel', edits });
                        await use('run_simulation', { seconds: 0.5 });
                        await use('view_design', { seconds: 0.5 });
                        await use('stress_test', { part: 'axle', holds: [{ on: [0, 0, -20] }], loads: [{ on: [0, 0, 20], force: [0, -1, 0] }] });
                        yield say('Done');
                    },
                    async cancel() {},
                },
                $$harness.createSandbox(),
            );

            const done = Promise.withResolvers<void>();

            const emit = context.store.emit!;

            context.store.emit = (event) => {

                emit(event);

                if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve();
            };

            const caller = appRouter.createCaller({
                ...context,
                db: createFakeDb().db,
                workspace,
                room: createRoom(context, { space: async () => ({ free: Infinity, total: Infinity }) }),
            });

            const { id: designId } = await caller.design.create({ name: 'Wheel' });

            heard.length = 0;
            await caller.agent.sendMessage({ designId, clientMessageId: 'first', message: 'Spin a wheel' });
            await done.promise;

            const isTeam = workspace === 'team';

            expect(heard.slice(0, 4)).toEqual([
                ['design', isTeam],
                ['probe', isTeam],
                ['probe', isTeam],
                ['stress', isTeam],
            ]);
        }
    } finally {

        for (const spy of spies) spy.mockRestore();
    }
}, 60000);

test('tools report broken files and invalid input to the model instead of failing the turn', async () => {

    const { call, workspace } = await setup();

    expect((await call('run_simulation', { seconds: 99 })).text).toStartWith('INVALID_JSON');

    await writeFile(join(workspace, 'assembly.json'), '{ not json');

    const broken = await call('check_design', {});

    expect(broken.isError).toBe(true);
    expect(broken.text).toContain('assembly.json');
}, 60000);

test('show_parts points the viewport at known parts only', async () => {

    const { call, events } = await setup();

    const viewport = () => events.filter((event) => event.type.startsWith('viewport.')).map((event) => event.type);

    expect((await call('show_parts', { partIds: ['ghost'] })).text).toContain('Unknown part IDs: ghost');
    expect(viewport()).toEqual([]);

    await call('show_parts', { partIds: ['wheel'] });

    expect(viewport()).toEqual(['viewport.highlight', 'viewport.focus']);
});

test('set_environment saves a built world that the next run_simulation uses', async () => {

    const { call, target } = await setup();

    // The wheel hangs from a fixed axle at the origin, so on an empty world nothing touches it.
    const before = JSON.parse((await call('run_simulation', { seconds: 0.5 })).text);

    expect(before.metrics.find((metric: { metric: string }) => metric.metric === 'contacts')?.value ?? 0).toBe(0);

    const result = await call('set_environment', { gravity: 'moon', features: [{ type: 'ground' }, { type: 'ramp', angleDeg: 20, x: 1 }] });

    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('Gravity moon');
    expect(result.text).toContain('4 fixed objects');

    const { environment } = await $$experiment.get(target);

    expect(environment.gravity).toEqual({ x: 0, y: -1.62, z: 0 });
    expect(environment.objects.map((object) => object.id)).toEqual(['ground-1', 'ramp-1', 'ramp-1-support', 'ramp-1-landing']);

    // The ground's top is y = 0, so it now cuts through the lower half of the 80 mm wheel.
    const after = JSON.parse((await call('run_simulation', { seconds: 0.5 })).text);

    expect(after.metrics.find((metric: { metric: string }) => metric.metric === 'contacts')?.value).toBeGreaterThan(0);
}, 60000);

test('set_environment rejects out-of-range specs and keeps the saved world', async () => {

    const { call, target } = await setup();

    const saved = (await $$experiment.get(target)).environment;

    for (const spec of [{ features: [{ type: 'ramp', angleDeg: 89 }] }, { gravity: 'jupiter' }, { features: Array.from({ length: 13 }, () => ({ type: 'ground' })) }]) {

        const result = await call('set_environment', spec);

        expect(result.isError).toBe(true);
        expect(result.text).toStartWith('INVALID_JSON');
    }

    expect((await call('set_environment', { features: [{ type: 'ramp', angleDeg: 89 }] })).text).toContain('features.0.angleDeg');
    expect((await $$experiment.get(target)).environment).toEqual(saved);
});

test('apply_edits adds a part to a linkage that is saved in shorthand', async () => {

    const { workspace, call } = await setup();

    const steel = { name: 'Steel', density: 7800, friction: 0.3 };

    await writeFile(
        join(workspace, 'design.ts'),
        "import { makeBox } from 'replicad';\nexport function design() {\n    const base = makeBox([0, 0, 0], [40, 20, 5]);\n    const arm = makeBox([0, 0, 6], [40, 8, 10]);\n    const foot = makeBox([0, 0, -6], [10, 10, -1]);\n    return { base, arm, foot };\n}\n",
    );
    await writeFile(
        join(workspace, 'assembly.json'),
        JSON.stringify({
            version: 1,
            name: 'Lever',
            links: [
                ['base', 'Base', 'fixed', steel],
                ['arm', 'Arm', 'dynamic', steel],
            ],
            hinges: [['pivot', 'base', 'arm', [4, 4, 5], 'z']],
        }),
    );

    const transform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const result = await call('apply_edits', { summary: 'Add a foot', parts: [{ id: 'foot', name: 'Foot', geometry: 'foot', motion: 'fixed', material: steel, transform }] });

    expect(result.text).not.toContain('unchanged');

    const saved = JSON.parse(await readFile(join(workspace, 'assembly.json'), 'utf8'));

    expect(saved.parts.map((part: { id: string }) => part.id)).toEqual(['base', 'arm', 'foot']);
    expect(saved.joints.map((joint: { id: string }) => joint.id)).toEqual(['pivot']);
    expect(saved.links).toBeUndefined();
}, 60000);

const within = (value: number, wanted: number, share: number) => expect(Math.abs(value / wanted - 1)).toBeLessThan(share);

test('stress_test with only a part runs the suggested setup and saves it', async () => {

    const { call, files, stressTests, published } = await setup();

    const result = await call('stress_test', { part: 'wheel' });

    expect(result.isError).toBeUndefined();
    expect(result.detail).toMatch(/^Wheel · >1000× safety · (< )?[\d.]+ mm$/);

    const answer = JSON.parse(result.text);

    expect(answer).toMatchObject({ part: 'wheel', result: 'Estimated pass', strength: { grade: 'Aluminium 6061-T6', assumedFrom: 'Aluminum' } });
    expect(answer.setup).toMatchObject({
        from: 'suggested',
        holds: [{ label: 'Held by Axle', kind: 'fixed' }],
        loads: [{ label: 'Push of a hand', force: [0, -50, 0] }],
        weight: true,
    });
    // The hold carries the push and the 1.6 N that the wheel weighs, straight up.
    expect(answer.reactions[0].forceN[0]).toBe(0);
    within(answer.reactions[0].forceN[1], 51.6, 0.01);
    expect(result.text.length).toBeLessThan(1500);

    expect(await files()).not.toContain('preview.json');
    expect(await stressTests()).toMatchObject([{ partId: 'wheel', name: answer.test, author: 'agent' }]);
    expect(published).toEqual([]);
}, 60000);

test('stress_test judges the loads it is given and repeats them by name', async () => {

    const { call, stressTests } = await setup();

    const setUp = {
        part: 'axle',
        name: 'Tip load',
        holds: [{ on: [[0, 0, -20]], label: 'Clamp' }],
        loads: [{ on: [0, 0, 20], force: [0, -100, 0] }],
        required_safety: 10,
        max_deflection_mm: 0.05,
    };

    const first = await call('stress_test', setUp);

    const answer = JSON.parse(first.text);

    // A round bar of 10 mm, 40 mm long: 32 F L / π d³ and F L³ / 3 E I with a little shear on top.
    within(answer.peak.mpa, 40.7, 0.12);
    within(answer.deflection.mm, 0.0225, 0.05);
    within(answer.safety, 235 / answer.peak.mpa, 0.01);
    expect(answer).toMatchObject({ result: 'Estimated fail', rules: [{ rule: 'strength', needed: 'at least 10×', passed: false }, { rule: 'deflection', needed: 'at most 0.05 mm', passed: true }] }); // prettier-ignore
    expect(answer.peak.atMm[2]).toBeLessThan(-18);
    expect(answer.next).toMatch(/weakest spot is the round face Ø10 mm, next to “Clamp”.* a grade of at least \d+ MPa/);
    expect(answer.next).not.toContain('bends');
    expect(answer.setup).toBeUndefined();
    expect(first.detail).toMatch(/^Axle · [\d.]+× safety, 10× needed · 0\.02\d* mm$/);

    // The name alone is enough to test again, here with a stronger grade, and takes the place of the first result.
    const again = JSON.parse((await call('stress_test', { part: 'axle', name: 'tip load', material: 'steel-4140' })).text);

    expect(again.setup).toMatchObject({ from: 'saved', holds: [{ label: 'Clamp', on: [[0, 0, -20]] }], loads: [{ on: [[0, 0, 20]], force: [0, -100, 0] }] });
    expect(again.result).toBe('Estimated pass');
    within(again.safety / answer.safety, 655 / 235, 0.01);
    expect(await stressTests()).toMatchObject([{ grade: 'steel-4140', requiredSafety: 10, maxDeflectionMm: 0.05 }]);
}, 60000);

test('stress_test repeats a test of the user by its name and never bends it', async () => {

    const { call, target, stressTests } = await setup();

    const source = { design: await readFile(new URL('design.ts', reference), 'utf8'), assembly: JSON.parse(await readFile(new URL('assembly.json', reference), 'utf8')) };

    const model = DesignPreviewZod.parse(await $$harness.createSandbox().compile(source, new AbortController().signal));

    const own = {
        id: 'test-1',
        name: 'Tip load',
        partId: 'axle',
        requiredSafety: 10,
        holds: [{ id: 'hold-1', kind: 'fixed' as const, on: [{ x: 0, y: 0, z: -20 }] }],
        loads: [{ id: 'load-1', kind: 'force' as const, on: [{ x: 0, y: 0, z: 20 }], force: { x: 0, y: -100, z: 0 } }],
        // Tested as on the moon, which the design knows nothing about.
        gravity: { x: 0, y: -1.62, z: 0 },
    };

    await $$stressTest.run(target, own, { model });

    const again = JSON.parse((await call('stress_test', { part: 'axle', name: ' tip LOAD' })).text);

    expect(again).toMatchObject({ result: 'Estimated fail', setup: { from: 'saved' } });
    expect(await stressTests()).toMatchObject([{ id: 'test-1', name: 'Tip load', requiredSafety: 10, author: 'user', gravity: own.gravity }]);

    // An easier target makes another test. The one that failed stays as the user set it up.
    expect((await call('stress_test', { part: 'axle', name: 'Tip load', required_safety: 2 })).isError).toBeUndefined();
    expect(await stressTests()).toMatchObject([
        { id: 'test-1', requiredSafety: 10, author: 'user' },
        { name: 'Tip load', requiredSafety: 2, author: 'agent' },
    ]);
}, 60000);

test('stress_test speaks the coordinates of the assembled model for a turned part', async () => {

    const { call, workspace, stressTests } = await setup();

    // A bar of 100 mm that lies along its own X axis and stands upright in the model.
    const transform = { position: { x: 0.2, y: 0.05, z: 0 }, rotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 } };

    await writeFile(
        join(workspace, 'design.ts'),
        "import { makeBox } from 'replicad';\nexport function design() {\n    const bar = makeBox([0, 0, 0], [100, 10, 10]);\n    return { bar };\n}\n",
    );
    await writeFile(
        join(workspace, 'assembly.json'),
        JSON.stringify({
            version: 1,
            name: 'Post',
            parts: [{ id: 'bar', name: 'Post', geometry: 'bar', motion: 'fixed', material: { name: 'Steel', density: 7850, friction: 0.3 }, transform }],
            joints: [],
        }),
    );

    const push = { on: [[195, 150, 5]], force: [100, 0, 0] };

    const answer = JSON.parse((await call('stress_test', { part: 'bar', name: 'Push', holds: [{ on: [[195, 50, 5]] }], loads: [push] })).text);

    within(answer.deflection.mm, 0.1967, 0.02);
    within(answer.peak.mpa, 60, 0.12);
    // Pulled on the left and pressed on the right, just above the foot.
    expect(answer.peak.on).toMatch(/^(Left|Right) face/);
    expect(answer.peak.atMm[1]).toBeWithin(50, 55);
    expect(answer.deflection.atMm[1]).toBe(150);
    // 0.77 N of own weight pull down along the post.
    expect(answer.reactions[0].forceN).toEqual([-100, expect.closeTo(0.77, 1), 0]);
    expect(answer.reactions[0].momentNm).toEqual([0, 0, expect.closeTo(10, 1)]);

    const [saved] = await stressTests();

    const near = (x: number, y: number, z: number) => ({ x: expect.closeTo(x, 4), y: expect.closeTo(y, 4), z: expect.closeTo(z, 4) });

    expect(saved).toMatchObject({ holds: [{ on: [near(0, 5, 5)] }], loads: [{ kind: 'force', on: [near(100, 5, 5)], force: near(0, -100, 0) }], gravity: near(-9.81, 0, 0) });

    // Reasons for a refusal name the places of the model too.
    expect((await call('stress_test', { part: 'bar', holds: [{ on: [[195, 20, 5]] }], loads: [push] })).text).toMatch(
        /at \(195, 20, 5\), which is 30 mm away.*its bottom face at \(19\d\.\d, 50, /,
    );
    expect((await call('stress_test', { part: 'bar', holds: [{ on: [[195, 50, 5]], kind: 'slides' }], loads: [push] })).text).toContain('sliding along the X axis');
}, 60000);

test('stress_test refuses what it cannot test and says what would work', async () => {

    const { call, workspace, stressTests } = await setup();

    const ghost = await call('stress_test', { part: 'ghost' });

    expect(ghost).toMatchObject({ isError: true, text: 'Unknown part ghost. The design has axle, wheel.' });

    const wrong = await call('stress_test', { part: 'wheel', material: 'unobtainium' });

    expect(wrong).toMatchObject({ isError: true, detail: 'Unknown material unobtainium' });

    for (const { id } of grades) expect(wrong.text).toContain(id + ' (');

    const json = await readFile(join(workspace, 'assembly.json'), 'utf8');

    await writeFile(join(workspace, 'assembly.json'), json.replace('"Aluminum"', '"Mystery"'));
    expect((await call('stress_test', { part: 'wheel' })).text).toMatch(/“Mystery” does not say how strong the part is.*petg \(45 MPa\)/);

    const on = [[0, 0, 20]];

    for (const [loads, reason] of [
        [[{ on }], 'Give exactly one of force, torque or mpa'],
        [[{ on, force: [0, 1, 0], mpa: 1 }], 'Give exactly one of force, torque or mpa'],
        [[{ on, mpa: 1, radius_mm: 2 }], 'radius_mm belongs to a force'],
        [[{ on, force: [0, 0, 0] }], 'Expected a force'],
    ] as const)
        expect(await call('stress_test', { part: 'axle', loads })).toMatchObject({ isError: true, text: expect.stringContaining(reason) });

    expect((await call('stress_test', { part: 'axle', loads: [], weight: false })).text).toStartWith('Nothing pushes on the part');
    expect(await stressTests()).toEqual([]);
}, 60000);

test('a run that is stopped stops its stress test and saves nothing', async () => {

    const { call, stressTests } = await setup();

    const controller = new AbortController();

    // The design is built by now, so the calculation, which takes more than a second, starts at once.
    await call('check_design', {});

    const running = call('stress_test', { part: 'axle', loads: [{ on: [[0, 0, -20]], torque: [0, 0, 3.21] }] }, controller.signal);

    setTimeout(() => controller.abort(new Error('Stopped by the user')), 500);

    await expect(running).rejects.toThrow('Stopped by the user');
    expect(await stressTests()).toEqual([]);
}, 60000);
