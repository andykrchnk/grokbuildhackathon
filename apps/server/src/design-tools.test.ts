import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, spyOn, test } from 'bun:test';

import { $$experiment, $$harness, $$stressTest } from '@repo/harness';
import type { AgentEvent } from '@repo/types';

import { openDesignTools, reference } from './design-tools-fixture.ts';
import { createDesignTools, type DesignToolHost } from './design-tools.ts';
import { appRouter, createContext } from './index.ts';
import { createRoom } from './room.ts';
import { createFakeDb } from './test-db.ts';

const root = await mkdtemp(join(tmpdir(), 'design-tools-'));

afterAll(() => rm(root, { recursive: true, force: true }));

const setup = (extra?: Partial<DesignToolHost>) => openDesignTools(root, extra);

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

const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

/** Boxes of 10 mm in a row, 5 mm apart, with welds to the first one that do not reach them. */
async function writeRow(workspace: string, count = 10) {

    const ids = Array.from({ length: count }, (_, i) => 'box' + i);

    await writeFile(
        join(workspace, 'design.ts'),
        "import { makeBox } from 'replicad';\n\nexport function design() {\n\n    const box = (x: number) => makeBox([x, 0, 0], [x + 10, 10, 10]);\n\n    return {\n" +
            ids.map((id, i) => '        ' + id + ': box(' + i * 15 + '),\n').join('') +
            '    };\n}\n',
    );
    await writeFile(
        join(workspace, 'assembly.json'),
        JSON.stringify({
            version: 1,
            name: 'Row',
            parts: ids.map((id) => ({ id, name: id, geometry: id, motion: 'fixed', material: { name: 'Steel', density: 7850, friction: 0.3 }, transform: still })),
            joints: ids.slice(1).map((id) => ({ id: 'weld-' + id, partA: 'box0', partB: id, type: 'fixed', frameA: still, frameB: still })),
        }),
    );
}

const idsOf = (items: { id: string }[]) => items.map(({ id }) => id);

test('apply_edits replaces every match on request and otherwise names the lines it has to choose from', async () => {

    const { workspace, call } = await setup();

    const design = () => readFile(join(workspace, 'design.ts'), 'utf8');

    const before = await design();

    const edit = { file: 'design.ts', old_text: 'makeCylinder(', new_text: 'makeCylinder(0.5 + ' };

    const unclear = await call('apply_edits', { summary: 'Thicker', edits: [edit] });

    expect(unclear.isError).toBe(true);
    expect(unclear.text).toContain('matches 3 places');
    expect(unclear.text).toContain('Line 6: const axle = makeCylinder(5, 40, [0, 0, -20]);');
    expect(unclear.text).toContain('Line 10: const bore =');
    expect(unclear.text).toContain('replace_all true');
    expect(await design()).toBe(before);

    // Nothing to replace stays a mistake, and the answer shows what is there instead.
    const old_text = '    const bore = makeCylinder(5.2, 14, [0, 0, -7]);\n    const rim = 3;';

    const missing = await call('apply_edits', { summary: 'Thicker', edits: [{ ...edit, old_text, replace_all: true }] });

    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('old_text was not found');
    expect(missing.text).toContain('From line 10 the file has:\n    const bore = makeCylinder(5.2, 14, [0, 0, -7]);\n\n    const wheel = blank.cut(bore);');
    expect(missing.text).toEndWith('The files are unchanged.');

    const unknown = await call('apply_edits', { summary: 'Thicker', edits: [{ ...edit, old_text: 'const spoke = 1;' }] });

    expect(unknown.text).toContain('Read the file again');

    expect((await call('apply_edits', { summary: 'Thicker', edits: [{ ...edit, replace_all: true }] })).isError).toBeUndefined();
    expect(await design()).toBe(before.replaceAll('makeCylinder(', 'makeCylinder(0.5 + '));
}, 60000);

test('apply_edits writes a whole file, and keeps the old one when the new one does not build', async () => {

    const { workspace, call } = await setup();

    const design = () => readFile(join(workspace, 'design.ts'), 'utf8');

    const before = await design();

    const thin = before.replace('makeCylinder(40, 12, [0, 0, -6])', 'makeCylinder(40, 8, [0, 0, -4])');

    const sizeZ = async (edit: object) => {

        const result = await call('apply_edits', { summary: 'Rewrite', edits: [{ file: 'design.ts', ...edit }] });

        return result.isError ? result.text : JSON.parse(result.text).parts[1].sizeMm[2];
    };

    expect(await sizeZ({ replace_file: true, new_text: thin })).toBe(8);
    expect(await design()).toBe(thin);

    // Models also leave the old text empty when they mean the whole file.
    expect(await sizeZ({ old_text: '', new_text: before })).toBe(12);
    expect(await design()).toBe(before);

    // Models write null for what they do not use.
    expect(await sizeZ({ old_text: null, replace_all: null, replace_file: true, new_text: thin })).toBe(8);
    expect(await sizeZ({ old_text: thin, new_text: before, replace_file: null })).toBe(12);

    // A piece of the file that was meant for one place does not build as a whole file.
    expect(await sizeZ({ new_text: 'const spokes = 5;' })).toEndWith('The files are unchanged.');
    expect(await design()).toBe(before);
}, 60000);

describe('a first version that does not build', () => {

    async function begin(extra: Partial<DesignToolHost> = {}) {

        const studio = await setup(extra);

        const files = () => Promise.all(['design.ts', 'assembly.json'].map((name) => readFile(join(studio.workspace, name), 'utf8')));

        const good = await files();

        await writeFile(join(studio.workspace, 'design.ts'), '');
        await writeFile(join(studio.workspace, 'assembly.json'), 'null\n');

        const change = (edits: object[]) => studio.call('apply_edits', { summary: 'Build the wheel', edits });

        const first = (design: string, json = good[1]) =>
            change([
                { file: 'design.ts', replace_file: true, new_text: design },
                { file: 'assembly.json', replace_file: true, new_text: json },
            ]);

        return { ...studio, files, good, change, first };
    }

    /** A compiler without room for the next build. */
    function busyOnce() {

        const { compile } = $$harness.createSandbox();

        const compiler = {
            isBusy: true,
            async compile(...args: Parameters<typeof compile>) {

                if (!compiler.isBusy) return compile(...args);
                compiler.isBusy = false;
                throw new Error('The CAD compiler is busy. Try again in a moment.');
            },
        };

        return compiler;
    }

    test('stays in the files, so that one line corrects it', async () => {

        const { files, good, change, first, published } = await begin();

        const wrong = good[0].replace('makeCylinder(5, 40, [0, 0, -20])', 'makeCylinder(5, 40, [0, 0, -20]).fillet(50)');

        const refused = await first(wrong);

        expect(refused.isError).toBe(true);
        expect(refused.text).toContain('fillet');
        expect(refused.text).toContain('This first version is in the files');
        expect(await files()).toEqual([wrong, good[1]]);
        expect(published).toEqual([]);

        // A correction that brings another mistake is progress as well.
        const worse = await change([{ file: 'design.ts', old_text: '.fillet(50)', new_text: '.chamfer(60)' }]);

        expect(worse.text).toContain('This first version is in the files');
        expect((await files())[0]).toContain('.chamfer(60)');

        // What cannot even be applied leaves it alone.
        expect((await change([{ file: 'design.ts', old_text: '.fillet(50)', new_text: '' }])).text).toEndWith('The files are unchanged.');

        expect((await change([{ file: 'design.ts', old_text: '.chamfer(60)', new_text: '' }])).isError).toBeUndefined();
        expect(await files()).toEqual(good);
        expect(published).toHaveLength(1);

        // From now on there is a version to go back to.
        expect((await change([{ file: 'design.ts', old_text: 'makeCylinder(5, 40', new_text: 'makeCylinder(0, 40' }])).text).toEndWith('The files are unchanged.');
        expect(await files()).toEqual(good);
    }, 60000);

    test('builds as it is once the compiler has room, and then counts as built', async () => {

        const compiler = busyOnce();

        const { files, good, change, first, call } = await begin(compiler);

        const busy = await first(good[0]);

        // People read the reason only, not what the model should do.
        expect(busy.detail).toBe('Build failed: The CAD compiler is busy. Try again in a moment.');
        expect(busy.text).toContain('build it again with check_design');
        expect((await first(good[0])).isError).toBeUndefined();

        compiler.isBusy = true;

        const again = await change([{ file: 'design.ts', old_text: 'makeCylinder(5, 40', new_text: 'makeCylinder(6, 40' }]);

        // There is a version that builds by now, whatever went wrong.
        expect(again.text).toEndWith('The files are unchanged.');
        expect(await files()).toEqual(good);
        expect((await call('check_design', {})).isError).toBeUndefined();
    }, 60000);

    test('is no draft any more once another tool has built it', async () => {

        const { files, good, change, first, call } = await begin(busyOnce());

        await first(good[0]);
        expect((await call('check_design', {})).isError).toBeUndefined();
        expect((await change([{ file: 'design.ts', old_text: 'makeCylinder(5, 40', new_text: 'makeCylinder(0, 40' }])).text).toEndWith('The files are unchanged.');
        expect(await files()).toEqual(good);
    }, 60000);

    test('stays when a file is missing or is no JSON', async () => {

        const { files, good, change, first } = await begin();

        expect((await change([{ file: 'design.ts', replace_file: true, new_text: good[0] }])).text).toContain('This first version is in the files');
        expect((await first(good[0], good[1].slice(0, -20))).text).toContain('assembly.json: expected valid JSON');
        expect((await files())[0]).toBe(good[0]);
        expect((await change([{ file: 'assembly.json', replace_file: true, new_text: good[1] }])).isError).toBeUndefined();
    }, 60000);

    test('does not reach the files of a team, and is not kept when it is too long to read', async () => {

        const shared = await begin({ isShared: () => true });

        expect((await shared.first('nonsense')).text).toEndWith('The files are unchanged.');
        expect(await shared.files()).toEqual(['', 'null\n']);

        const alone = await begin();

        expect((await alone.first('// xxxx')).text).toContain('This first version is in the files');
        expect((await alone.change([{ file: 'design.ts', old_text: 'x', new_text: ' '.repeat(150_000), replace_all: true }])).text).toEndWith('The files are unchanged.');
        expect(await alone.files()).toEqual(['// xxxx', alone.good[1]]);
    }, 60000);
});

test('nobody in a team writes a whole file over what others changed since', async () => {

    const { workspace, call } = await setup({ isShared: () => true });

    const design = () => readFile(join(workspace, 'design.ts'), 'utf8');

    const before = await design();

    for (const edit of [{ replace_file: true }, { old_text: '' }, {}]) {

        const refused = await call('apply_edits', { summary: 'Rewrite', edits: [{ file: 'design.ts', new_text: before + '\n', ...edit }] });

        expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('others in the team may have changed') });
    }

    expect(await design()).toBe(before);

    // Nobody loses anything in an empty file.
    await writeFile(join(workspace, 'design.ts'), '');
    expect((await call('apply_edits', { summary: 'Begin', edits: [{ file: 'design.ts', new_text: before }] })).isError).toBeUndefined();
    expect(await design()).toBe(before);
}, 60000);

test('apply_edits finds text in assembly.json however its lines are broken, and writes one line for each part and joint', async () => {

    const { workspace, call } = await setup();

    const json = () => readFile(join(workspace, 'assembly.json'), 'utf8');

    const edit = async (...edits: object[]) => call('apply_edits', { summary: 'Change', edits: edits.map((one) => ({ file: 'assembly.json', ...one })) });

    // The file is indented here, and the model quotes it in one line.
    const loose = await edit({ old_text: '"name":"Aluminum", "density":2700,', new_text: '"name": "Two  words", "density": 2700,' });

    expect(loose.isError).toBeUndefined();
    expect(JSON.parse(await json()).parts[1].material.name).toBe('Two  words');

    // Spaces inside a name count, and a number has to be the whole number.
    expect((await edit({ old_text: '{"name": "Two words"', new_text: '{"name": "Steel"' })).text).toContain('not found');
    expect((await edit({ old_text: '"density":270', new_text: '"density":280' })).text).toContain('not found');

    const twice = await edit({ old_text: '{"x":0,"y":0,"z":0,"w":1}', new_text: '{"x":0,"y":0,"z":1,"w":0}' });

    expect(twice.text).toMatch(/matches 4 places[^]*Line 21: "rotation": \{\n/);

    await call('apply_edits', { summary: 'Rename', name: 'Cart wheel' });

    const lines = (await json()).split('\n');

    expect(lines.slice(0, 5)).toEqual(['{', '  "version": 1,', '  "name": "Cart wheel",', '  "parts": [', expect.stringMatching(/^ {4}\{"id":"axle",.*\},$/)]);
    expect(lines).toHaveLength(12);

    // Two frames share this line, so the answer shows what stands in front of each.
    const frames = await edit({ old_text: '{"position":{"x":0,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0,"w":1}},"', new_text: '' });

    expect(frames.text).toContain('Line 9: {"id":"bearing"');
    expect(frames.text).toMatch(/"frameA":\{"pos[^]*"frameB":\{"pos/);

    // Both layouts at once: replacing all of them leaves none out.
    await writeFile(join(workspace, 'assembly.json'), (await json()).replace('"friction":0.3', '"friction": 0.3'));
    expect((await edit({ old_text: '"friction":0.3', new_text: '"friction":0.4', replace_all: true })).isError).toBeUndefined();
    expect(JSON.parse(await json()).parts.map((part: { material: { friction: number } }) => part.material.friction)).toEqual([0.4, 0.4]);

    // A number that only begins like the quoted one is another number.
    await writeFile(join(workspace, 'assembly.json'), (await json()).replace('"friction":0.4', '"friction":0.45').replace(/"friction": 0\.4\b/, '"friction":0.4'));
    expect((await edit({ old_text: '"friction":0.4', new_text: '"friction":0.2', replace_all: true })).isError).toBeUndefined();
    expect((await json()).match(/"friction":\s*[\d.]+/g)!.toSorted()).toEqual(['"friction":0.2', '"friction":0.45']);
    await edit({ old_text: '"friction":0.2', new_text: '"friction":0.4' });

    // Another layout alone changes nothing about the design.
    expect((await edit({ old_text: '"friction":0.4}', new_text: '"friction": 0.4 }', replace_all: true })).text).toStartWith('Nothing changed');
}, 60000);

test('a change to a larger design lists only what it touched, and check_design lists everything', async () => {

    const changes: string[][] = [];

    const { workspace, host, call } = await setup({ changed: (_, parts) => void changes.push(parts) });

    await writeRow(workspace);

    const longer = (from: number, to: number) => ({ summary: 'Move it', edits: [{ file: 'design.ts', old_text: 'box(' + from + ')', new_text: 'box(' + to + ')' }] });

    // Nobody has built these files in this run, so there is nothing to compare with.
    const first = JSON.parse((await call('apply_edits', longer(135, 140))).text);

    expect([first.partCount, first.jointCount, first.parts.length, first.joints.length, first.changed]).toEqual([10, 9, 10, 9, undefined]);

    const second = JSON.parse((await call('apply_edits', { ...longer(140, 145), remove: ['box3'] })).text);

    expect(second).toMatchObject({ ok: false, partCount: 9, jointCount: 8, removed: ['box3', 'weld-box3'] });
    // The welds reach through thin air, and every one of them is said, also about parts that did not change.
    expect(second.problems).toHaveLength(8);
    expect(second.sizeMm).toEqual([155, 10, 10]);
    expect(second.massG).toBeGreaterThan(0);
    expect(idsOf(second.changed.parts)).toEqual(['box9']);
    expect(second.changed.parts[0].sizeMm).toEqual([10, 10, 10]);
    expect(second.changed.joints).toEqual([]);
    expect(second.parts).toBeUndefined();
    expect(second.others).toBe('8 other parts and 8 other joints as before. check_design lists all of them.');
    expect(changes.at(-1)).toEqual(['box9', 'box3']);

    const all = JSON.parse((await call('check_design', {})).text);

    expect([all.parts.length, all.joints.length, all.changed]).toEqual([9, 8, undefined]);

    // Another member of the team changes the same files. The next answer names only what its own call did.
    const mate = createDesignTools(host).find(({ name }) => name === 'apply_edits')!;

    const theirs = JSON.parse((await mate.run(longer(15, 14), new AbortController().signal)).text);

    expect(idsOf(theirs.changed.parts)).toEqual(['box1']);
    expect(idsOf(JSON.parse((await call('apply_edits', longer(30, 29))).text).changed.parts)).toEqual(['box2']);

    // A build that failed changes nothing, so the last one that worked is still the one before.
    expect((await call('apply_edits', longer(60, NaN))).isError).toBe(true);
    expect(idsOf(JSON.parse((await call('apply_edits', longer(60, 61))).text).changed.parts)).toEqual(['box4']);

    // Files that were written by hand were not built yet, so nobody can tell what is new about them.
    await writeRow(workspace);
    expect(JSON.parse((await call('apply_edits', longer(135, 140))).text).parts).toHaveLength(10);
}, 60000);

test('then answers with a picture, overlaps and a simulation of the build that was just made', async () => {

    const seen: unknown[] = [];

    let busy = 0;

    const { workspace, call, played } = await setup({
        viewed: (source) => void seen.push(source),
        async exclusive(change) {

            busy++;

            try {

                return await change();
            } finally {

                busy--;
            }
        },
    });

    const waiting: number[] = [];

    const { render, probe } = $$harness;

    const spies = [
        spyOn($$harness, 'render').mockImplementation((...input) => (waiting.push(busy), render(...input))),
        spyOn($$harness, 'probe').mockImplementation((...input) => (waiting.push(busy), probe(...input))),
    ];

    try {

        const wider = { summary: 'Wider', edits: [{ file: 'design.ts', old_text: 'makeCylinder(5, 40', new_text: 'makeCylinder(5.1, 40' }] };

        const plain = await call('apply_edits', wider);

        expect([plain.image, seen.length, waiting.length]).toEqual([undefined, 0, 0]);

        const result = await call('apply_edits', {
            summary: 'Too wide',
            edits: [{ file: 'design.ts', old_text: 'makeCylinder(5.1, 40', new_text: 'makeCylinder(6, 40' }],
            then: { view: { views: ['top'], colors: 'parts' }, overlaps: true, simulate: { seconds: 0.5, part: 'wheel', axis: 'z' } },
        });

        const answer = JSON.parse(result.text);

        expect(answer).toMatchObject({ partCount: 2, jointCount: 1, overlaps: { count: 0, worst: [] }, simulate: { seconds: 0.5 } });
        expect(answer.view).toContain('Colors: axle');
        expect(idsOf(answer.parts)).toEqual(['axle', 'wheel']);
        expect(answer.simulate.motion[0].part).toBe('wheel');
        expect([...result.image!.slice(1, 4)]).toEqual([...Buffer.from('PNG')]);
        expect(seen).toEqual([await $$experiment.readWorkspace(workspace)]);
        expect(result.detail).toStartWith('2 parts, ');
        expect(result.detail).toContain(' · no overlaps · wheel moved up to ');

        // Teammates do not wait for a picture or a simulation.
        expect(waiting).toEqual([0, 0]);

        await Bun.sleep(50);
        expect(played.length).toBeGreaterThan(0);

        // The words that models use for "with the defaults" and "not this one".
        const checked = await call('check_design', { then: { view: true, overlaps: false, simulate: false } });

        expect(checked.image).toBeDefined();
        expect(Object.keys(JSON.parse(checked.text))).not.toContain('simulate');
        expect(Object.keys(JSON.parse(checked.text))).not.toContain('overlaps');
    } finally {

        for (const spy of spies) spy.mockRestore();
    }
}, 60000);

test('a check that fails says so in its own place, and the build still counts', async () => {

    const seen: unknown[] = [];

    const { workspace, call } = await setup({ viewed: (source) => void seen.push(source) });

    const wider = (from: string, to: string) => ({
        summary: 'Wider',
        edits: [{ file: 'design.ts', old_text: 'makeCylinder(' + from + ', 40', new_text: 'makeCylinder(' + to + ', 40' }],
    });

    const then = { view: { parts: ['ghost'] }, overlaps: true, simulate: { seconds: 0.5 } };

    const result = await call('apply_edits', { ...wider('5', '4.9'), then });

    const answer = JSON.parse(result.text);

    expect(result.isError).toBeUndefined();
    expect(result.image).toBeUndefined();
    expect(answer.ok).toBe(true);
    expect(answer.view.problem).toContain('ghost');
    expect([answer.overlaps.count, answer.simulate.seconds]).toEqual([0, 0.5]);
    expect(seen).toEqual([]);
    expect(await readFile(join(workspace, 'design.ts'), 'utf8')).toContain('makeCylinder(4.9, 40');

    const probe = spyOn($$harness, 'probe').mockImplementation(() => Promise.reject(new Error('no room')));

    try {

        const unlucky = await call('check_design', { then: { simulate: {} } });

        expect(unlucky.isError).toBeUndefined();
        expect(JSON.parse(unlucky.text).simulate).toEqual({ problem: 'The simulation failed: no room' });

        // Without a build there is nothing to look at.
        const broken = await call('apply_edits', { ...wider('4.9', 'nope'), then: { simulate: {} } });

        expect(broken.isError).toBe(true);
        expect(probe).toHaveBeenCalledTimes(1);

        // Whoever stops the run ends the checks too.
        const controller = new AbortController();

        probe.mockImplementation(() => {

            controller.abort(new Error('Stopped by the user'));

            return Promise.reject(new Error('no room'));
        });

        await expect(call('check_design', { then: { simulate: {} } }, controller.signal)).rejects.toThrow('Stopped by the user');
    } finally {

        probe.mockRestore();
    }

    expect((await call('check_design', { then: { view: { seconds: 2 } } })).text).toStartWith('INVALID_JSON');

    for (const then of [null, { overlaps: null, view: null, simulate: null }]) expect((await call('check_design', { then })).isError).toBeUndefined();
}, 60000);

test('overlaps names the deepest pairs that share no joint', async () => {

    const { workspace, call } = await setup();

    await writeRow(workspace);

    const row = await readFile(join(workspace, 'design.ts'), 'utf8');

    // Boxes 1 to 9 now reach 1 to 8 mm into the next one. Their joints lead to box 0 alone.
    let at = 15;

    const packed = row.replace(/box\((\d+)\),/g, (whole, x) => {

        const i = Number(x) / 15;

        if (i < 2) return whole;
        at += 10 - (i - 1);

        return 'box(' + at + '),';
    });

    const { overlaps } = JSON.parse(
        (await call('apply_edits', { summary: 'Pack', edits: [{ file: 'design.ts', new_text: packed, replace_file: true }], then: { overlaps: true } })).text,
    );

    expect(overlaps.count).toBeGreaterThan(5);
    expect(overlaps.worst).toHaveLength(5);

    const depths = overlaps.worst.map((pair: { depthMm: number }) => pair.depthMm);

    expect(depths).toEqual(depths.toSorted((a: number, b: number) => b - a));
    expect(overlaps.worst.every((pair: { parts: string[] }) => !pair.parts.includes('box0'))).toBe(true);
}, 60000);

test('run_simulation passes on why a value is missing', async () => {

    const { call } = await setup();

    const { probe } = $$harness;

    const spy = spyOn($$harness, 'probe').mockImplementation(async (...input) => ({ ...(await probe(...input)), note: 'The wheel turns about Z, not X.' }));

    try {

        expect(JSON.parse((await call('run_simulation', { seconds: 0.5 })).text).note).toBe('The wheel turns about Z, not X. The motion is now playing in the user viewport.');
    } finally {

        spy.mockRestore();
    }
}, 60000);
