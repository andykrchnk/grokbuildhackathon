import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { $$cad } from '@repo/cad';
import { DesignFormatError, type CheckSet, type Experiment, type ExperimentInput, type TestPlan } from '@repo/types';

import { changeChecks } from './changes.ts';
import { $$experiment } from './experiment.ts';
import { $$harness, type Optimization } from './harness.ts';

const gravity = { x: 0, y: -9.81, z: 0 };

const bookEnd: TestPlan = {
    seconds: 10,
    part: 'upright',
    axis: 'z',
    driver: null,
    checks: [
        { metric: 'width', operator: 'atLeast', target: 100 },
        { metric: 'width', operator: 'atMost', target: 100 },
        { metric: 'height', operator: 'atLeast', target: 120 },
        { metric: 'height', operator: 'atMost', target: 120 },
    ],
    unsupported: ['Base plate: 90 mm wide'],
};

const brief: ExperimentInput = { task: { requirements: 'A book end with an upright plate of 100 x 4 x 120 mm' }, environment: { gravity, objects: [] }, objectives: [] };

/** An experiment as it is after its first plan was frozen. */
async function planned(t: TestContext, tests?: TestPlan, input = brief) {

    const root = await mkdtemp(join(tmpdir(), 'checks-'));

    t.after(() => rm(root, { recursive: true, force: true }));

    const target = { root, experimentId: 'book-end' };

    await $$experiment.create(target, input);

    if (tests) await $$experiment.freeze(target, tests);

    return { target, experiment: await $$experiment.get(target) };
}

const checksOf = (set: CheckSet | undefined) => (set && 'tests' in set ? set.tests.checks : undefined);

const height = (quote: string, atLeast: number | null, atMost: number | null) => ({ changes: [{ quote, metric: 'height', atLeast, atMost }] });

test('a new size replaces the old one and leaves every other check alone', async (t) => {

    const { target, experiment } = await planned(t, bookEnd);

    const changed = changeChecks(experiment, 'Make the upright plate 140 mm tall and add one triangular rib', height('140 mm tall', 140, 140));

    assert.deepEqual(checksOf(changed?.set), [
        { metric: 'width', operator: 'atLeast', target: 100 },
        { metric: 'width', operator: 'atMost', target: 100 },
        { metric: 'height', operator: 'atLeast', target: 140 },
        { metric: 'height', operator: 'atMost', target: 140 },
    ]);
    assert.equal(changed?.summary, 'height 120 → 140 mm');

    await $$experiment.freezeChecks(target, 1, changed!.set!);

    const now = await $$experiment.get(target);

    assert.deepEqual(now.checkSet, { number: 2, said: ['140 mm tall'] });
    assert.deepEqual(
        now.objectives.map(({ metric, operator, target: value }) => metric + ' ' + operator + ' ' + value),
        ['width atLeast 100', 'width atMost 100', 'height atLeast 140', 'height atMost 140'],
    );
    assert.deepEqual(now.tests?.unsupported, ['Base plate: 90 mm wide']);

    // The set before it is still there, word for word.
    assert.deepEqual((await $$experiment.get(target, 1)).tests, bookEnd);
    assert.deepEqual(await $$experiment.get(target, 1), experiment);

    // Two changes of the same set cannot both win.
    await assert.rejects($$experiment.freezeChecks(target, 1, changed!.set!), { code: 'EEXIST' });
});

test('a message without a target changes nothing', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    assert.equal(changeChecks(experiment, 'Make it red', { changes: [] }), undefined);
    // A target that is repeated as it stands is no change either.
    assert.equal(changeChecks(experiment, 'Keep it 120 mm tall', height('120 mm tall', 120, 120)), undefined);
});

test('no target changes without the words of the user', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    const refused = (message: string, proposal: unknown) => assert.throws(() => changeChecks(experiment, message, proposal), DesignFormatError);

    refused('Add a rib', height('100 mm tall', 100, 100));
    refused('Add a rib', height('', null, null));
    refused('Add a rib', { changes: [{ metric: 'height', atLeast: 100, atMost: 100 }] });
    refused('Add a rib', { changes: [], seconds: { quote: 'in 5 s', value: 5 } });
    refused('Add a rib', { changes: [], unsupported: [{ quote: 'holds 5 kg', text: 'Holds 5 kg' }] });
    refused('Add a rib', { changes: [], unsupported: [{ quote: 'Add a rib', text: null, replaces: 7 }] });
    refused('140 mm tall', height('140 mm tall', 140, 120));
    refused('140 mm tall', { changes: [...height('140 mm tall', 140, 140).changes, ...height('140 mm tall', 100, null).changes] });

    // A first target needs a part to measure it on.
    const empty = { ...experiment, tests: { ...bookEnd, checks: [] } };

    assert.throws(() => changeChecks(empty, '140 mm tall', height('140 mm tall', 140, 140)), /measured part/);

    // Line breaks, capitals and typographic signs are no other words.
    assert.equal(changeChecks(experiment, 'Make it “140 mm\n  Tall”', height('"140 mm tall"', 140, 140))?.summary, 'height 120 → 140 mm');
});

test('a user can widen, drop and add targets', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    const range = changeChecks(experiment, 'Between 120 and 150 mm tall is fine', height('Between 120 and 150 mm tall', 120, 150));

    assert.equal(range?.summary, 'height 120 → 120 to 150 mm');

    const dropped = changeChecks(experiment, 'The height does not matter any more', height('The height does not matter', null, null));

    assert.equal(dropped?.summary, 'height 120 mm no longer checked');
    assert.deepEqual(
        checksOf(dropped?.set)?.map((check) => check.metric),
        ['width', 'width'],
    );

    const added = changeChecks(experiment, 'At most 3 parts please', { changes: [{ quote: 'At most 3 parts', metric: 'partCount', atLeast: null, atMost: 3 }] });

    assert.equal(added?.summary, 'part count ≤ 3 parts');
    assert.equal(checksOf(added?.set)?.length, 5);
});

test('what cannot be measured is replaced, added and dropped by name', async (t) => {

    const { target, experiment } = await planned(t, bookEnd);

    const changed = changeChecks(experiment, 'Base plate 110 mm wide, and it has to hold 5 kg', {
        changes: [],
        unsupported: [
            { quote: 'Base plate 110 mm wide', text: 'Base plate: 110 mm wide', replaces: 0 },
            { quote: 'hold 5 kg', text: 'Stress test: holds 5 kg' },
        ],
    });

    assert.deepEqual(changed?.set && 'tests' in changed.set && changed.set.tests.unsupported, ['Base plate: 110 mm wide', 'Stress test: holds 5 kg']);
    assert.equal(changed?.summary, '');
    await $$experiment.freezeChecks(target, 1, changed!.set!);
    assert.deepEqual((await $$experiment.get(target)).objectives, experiment.objectives);
});

test('another part is measured only when no check of the old one is left', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    const measured = { quote: 'a wheel instead', part: 'wheel', axis: 'x', driver: null };

    const message = 'Build a wheel instead, 200 mm high';

    assert.throws(() => changeChecks(experiment, message, { ...height('200 mm high', 200, 200), measured }), /width/);

    const changed = changeChecks(experiment, message, {
        changes: [...height('200 mm high', 200, 200).changes, { quote: 'a wheel instead', metric: 'width', atLeast: null, atMost: null }],
        measured,
    });

    assert.equal(changed?.set && 'tests' in changed.set && changed.set.tests.part, 'wheel');
    assert.equal(changed?.summary, 'height 120 → 200 mm, width 100 mm no longer checked, measured part upright → wheel, measured axis z → x');
});

test('a design that began without targets gets its first ones later', async (t) => {

    const { target, experiment } = await planned(t, { ...bookEnd, part: 'output', checks: [], unsupported: [] }, { ...brief, task: { requirements: 'Hello' } });

    assert.equal(experiment.task.simulation, undefined);

    const changed = changeChecks(experiment, 'Design a book end 120 mm tall', {
        ...height('120 mm tall', 120, 120),
        measured: { quote: 'book end', part: 'upright', axis: 'z', driver: null },
    });

    assert.equal(changed?.summary, 'height 120 mm');
    await $$experiment.freezeChecks(target, 1, changed!.set!);

    const now = await $$experiment.get(target);

    assert.equal(now.task.simulation?.trackPartId, 'upright');
    assert.equal(now.objectives.length, 2);
});

const drive = (requirements: string) => $$harness.plan({ ...brief, task: { requirements } });

test('a driving test takes a new distance, time and drift and keeps its other targets', async (t) => {

    const { target, experiment } = await planned(t, undefined, drive('Build a vehicle that travels 5 m in 3 s. Limit drift to 0.5 m.'));

    const changed = changeChecks(experiment, 'It has to drive 8 m in 4 s', {
        changes: [{ quote: '8 m', metric: 'forwardDistance', atLeast: 8, atMost: null }],
        seconds: { quote: 'in 4 s', value: 4 },
    });

    assert.equal(changed?.summary, 'forward distance ≥ 5 → ≥ 8 m, test time 3 → 4 s');
    await $$experiment.freezeChecks(target, 1, changed!.set!);

    const now = await $$experiment.get(target);

    assert.deepEqual(
        now.objectives.map(({ id, target: value }) => [id, value]),
        [
            ['distance', 8],
            ['upright', 30],
            ['drift', 0.5],
        ],
    );
    assert.equal(now.task.simulation?.steps, 480);
    assert.equal(now.task.simulation?.trackPartId, 'chassis');
    assert.deepEqual(now.environment, experiment.environment);

    // The width of the chassis is nothing a driving test measures.
    assert.throws(() => changeChecks(experiment, 'at most 300 mm wide', { changes: [{ quote: '300 mm wide', metric: 'width', atLeast: null, atMost: 300 }] }), DesignFormatError);
});

test('a distance beyond the end of the course is reported and not checked', async (t) => {

    const { experiment } = await planned(t, undefined, drive('Build a vehicle that climbs a 15 degree ramp and travels 5 m in 3 s'));

    const changed = changeChecks(experiment, 'Drive 60 m', { changes: [{ quote: '60 m', metric: 'forwardDistance', atLeast: 60, atMost: null }] });

    assert.equal(changed?.set, undefined);
    assert.match(changed?.unsupported[0] ?? '', /60 m.*course.*new design/i);
});

test('more time does not count without the distance it was meant for', async (t) => {

    const { experiment } = await planned(t, undefined, drive('Build a vehicle that climbs a 15 degree ramp and travels 5 m in 3 s'));

    const changed = changeChecks(experiment, 'Drive 60 m in 30 s', {
        changes: [{ quote: '60 m', metric: 'forwardDistance', atLeast: 60, atMost: null }],
        seconds: { quote: 'in 30 s', value: 30 },
    });

    assert.equal(changed?.set, undefined);
    assert.match(changed?.unsupported[0] ?? '', /60 m in 30 s/);
});

test('a quote is more than a piece that any message holds', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    const drop = (message: string, quote: string) => () => changeChecks(experiment, message, height(quote, null, null));

    for (const [message, quote] of [
        ['Add a rib', 'a'],
        ['Add a rib', 'Add'],
        ['Add a rib', 'dd a ri'],
        ['Make it 1400 mm wide', '140'],
        ['Make it 1400 mm wide', '400 mm'],
    ])
        assert.throws(drop(message, quote), /does not say/, quote);

    for (const [message, quote] of [
        ['Drop the height', 'Drop the height'],
        ['Výška je jedno', 'výška'],
        ['Make it 140mm tall', '140'],
        // Japanese puts no spaces between words.
        ['高さを自由にして', '高さを自由'],
        ['any', 'any'],
    ])
        assert.ok(drop(message, quote)(), quote);
});

test('a repeated target makes no new set', async (t) => {

    // The planner names both bounds in its own order.
    const { experiment } = await planned(t, { ...bookEnd, checks: [...bookEnd.checks].reverse() });

    assert.equal(changeChecks(experiment, 'Keep it 120 mm tall and add a rib', height('120 mm tall', 120, 120)), undefined);
});

test('wishes that nothing measures never fill the plan up', async (t) => {

    const full = { ...bookEnd, unsupported: Array.from({ length: 40 }, (_, index) => 'Wish ' + index) };

    const { experiment } = await planned(t, full);

    const changed = changeChecks(experiment, 'Comfortable to hold and 140 mm tall', {
        ...height('140 mm tall', 140, 140),
        unsupported: [{ quote: 'Comfortable to hold', text: 'Comfortable to hold' }],
    });

    assert.equal(changed?.summary, 'height 120 → 140 mm');

    const { unsupported } = (changed?.set && 'tests' in changed.set && changed.set.tests) || bookEnd;

    assert.deepEqual([unsupported.length, unsupported[0], unsupported.at(-1)], [40, 'Wish 1', 'Comfortable to hold']);
});

test('several wishes can take the place of one', async (t) => {

    const { experiment } = await planned(t, bookEnd);

    const changed = changeChecks(experiment, 'Base plate 110 mm wide and 60 mm deep', {
        changes: [],
        unsupported: [
            { quote: '110 mm wide', text: 'Base plate: 110 mm wide', replaces: 0 },
            { quote: '60 mm deep', text: 'Base plate: 60 mm deep', replaces: 0 },
        ],
    });

    assert.deepEqual(changed?.set && 'tests' in changed.set && changed.set.tests.unsupported, ['Base plate: 110 mm wide', 'Base plate: 60 mm deep']);
});

test('every change adds to the words that led to the current set', async (t) => {

    const { target, experiment } = await planned(t, bookEnd);

    await $$experiment.freezeChecks(target, 1, changeChecks(experiment, '140 mm tall', height('140 mm tall', 140, 140))!.set!);

    const second = changeChecks(await $$experiment.get(target), 'Rather 160 mm', height('160 mm', 160, 160));

    assert.equal(second?.summary, 'height 140 → 160 mm');
    await $$experiment.freezeChecks(target, 2, second!.set!);

    const { checkSet } = (await $$experiment.get(target)) satisfies Experiment;

    assert.deepEqual(checkSet, { number: 3, said: ['140 mm tall', '160 mm'] });
});

const plate = {
    parts: [
        {
            id: 'upright',
            name: 'Upright',
            geometry: 'upright',
            motion: 'fixed',
            material: { name: 'PLA', density: 1240, friction: 0.35 },
            transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        },
    ],
    joints: [],
};

/** Runs the design loop with a designer that builds the plate as high as each attempt says. */
async function build(target: { root: string; experimentId: string }, heights: number[], options: Partial<Optimization> = {}) {

    const context = { ...target, runtime: null };

    const told: string[] = [];

    const shown: number[] = [];

    const said: string[] = [];

    const built = await $$harness.design(context, {
        signal: new AbortController().signal,
        preview: () => {},
        progress: (message) => said.push(message),
        async edit(dir, instructions, history) {

            told.push(instructions);
            shown.push(history.length);
            await writeFile(join(dir, 'assembly.json'), JSON.stringify({ version: 1, name: 'Book end', ...plate }));
            await writeFile(join(dir, 'design.ts'), 'export function design() { return { upright: ' + heights[told.length - 1] + ' }; }\n');
        },
        compile(source) {

            const tall = Number(/upright: (\d+)/.exec(source.design)?.[1]);

            const box = { vertices: [0, 0, 0, 100, 0, 0, 0, tall, 0, 0, 0, 4], triangles: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };

            return $$cad.compileDesign({ run: async (_text, keys) => keys.map(() => box) }, source);
        },
        ...options,
    });

    const { parts, iterationId } = await $$experiment.preview(target);

    const tall = Math.round(Math.max(...parts[0].mesh.vertices.map(({ y }) => y)) * 1000);

    return { built, told, shown, said, saved: { tall, iterationId }, iterations: await $$experiment.getIterations(target), context };
}

const change = async (target: { root: string; experimentId: string }, message: string, proposal: unknown) => {

    const experiment = await $$experiment.get(target);

    await $$experiment.freezeChecks(target, experiment.checkSet?.number ?? 1, changeChecks(experiment, message, proposal)!.set!);
};

test('a later size judges the later design, and the earlier design keeps its verdict', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    const first = await build(target, [120]);

    assert.equal(first.iterations[0].evaluation.passed, true);

    await change(target, 'Make it 140 mm tall', height('140 mm tall', 140, 140));

    const second = await build(target, [140]);

    // One attempt is enough, and nothing puts the old size back.
    assert.deepEqual(second.shown, [0]);
    assert.equal(second.saved.tall, 140);
    assert.match(second.told[0], /height ≥140 mm, height ≤140 mm/);
    assert.match(second.told[0], /The user changed targets after the first request/);
    assert.deepEqual(
        second.iterations.map(({ checkSet, evaluation, objectives }) => [checkSet, evaluation.passed, objectives?.find(({ metric }) => metric === 'height')?.target]),
        [
            [undefined, true, 120],
            [2, true, 140],
        ],
    );
    // Each says which part its targets are about, so that nobody takes them for the whole design.
    assert.deepEqual(
        second.iterations.map(({ measured }) => measured),
        Array(2).fill({ part: bookEnd.part, driver: null }),
    );

    for (const { id } of second.iterations) assert.equal((await $$harness.evaluate(second.context, id)).passed, true);
});

test('versions are ranked only against others with the same targets', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    await build(target, [120]);
    await change(target, 'Make it 140 mm tall', height('140 mm tall', 140, 140));

    // Every attempt misses. The best of them stays, not the version that met the old size.
    const missed = await build(target, [130, 138, 100]);

    assert.equal(missed.saved.tall, 138);
    assert.equal(missed.saved.iterationId, missed.iterations[2].id);
    assert.deepEqual(missed.shown, [0, 1, 2]);
    assert.match(missed.told[1], /"measured":130/);

    // Without a new target the saved version is still the one to beat.
    const later = await build(target, [90, 91, 92]);

    assert.equal(later.saved.tall, 138);
    assert.deepEqual(later.shown, [3, 3, 3]);
});

test('a saved design is judged by a new target even when nobody has to edit it', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    await build(target, [126, 126, 126]);
    await change(target, '126 mm tall is fine as well', height('126 mm tall is fine', 120, 126));

    const accepted = await build(target, [126]);

    assert.equal(accepted.told.length, 1);
    assert.deepEqual(
        accepted.iterations.map(({ evaluation }) => evaluation.passed),
        [false, true],
    );
    assert.equal(accepted.saved.iterationId, accepted.iterations[1].id);

    // Nobody asked for an edit now, so the verdict stands and no further attempt starts.
    await change(target, 'Make it 140 mm tall', height('140 mm tall', 140, 140));

    const asked = await build(target, [126]);

    assert.equal(asked.told.length, 1);
    assert.equal(asked.iterations.length, 3);
    assert.equal(asked.iterations[2].evaluation.passed, false);
    // The same verdict is not repeated for the next message.
    assert.equal((await build(target, [126])).iterations.length, 3);
});

test('checks the message does not name still fail a design', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, { ...bookEnd, checks: bookEnd.checks.map((check) => (check.metric === 'width' ? { ...check, target: 80 } : check)) });

    await change(target, 'Make it 140 mm tall', height('140 mm tall', 140, 140));

    const { iterations } = await build(target, [140, 141, 142]);

    assert.equal(iterations[0].evaluation.passed, false);
    assert.deepEqual(!iterations[0].evaluation.passed && iterations[0].evaluation.failures.map(({ metric }) => metric), ['width']);
});

test('a target written during an attempt counts when that attempt is scored', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    let wishes = 1;

    const { iterations, saved, said, told } = await build(target, [140], {
        async adopt() {

            if (!wishes--) return 'same';
            await change(target, 'Rather 140 mm tall', height('140 mm tall', 140, 140));

            return 'changed';
        },
    });

    assert.equal(told.length, 1);
    assert.equal(saved.tall, 140);
    assert.deepEqual(
        iterations.map(({ checkSet, evaluation }) => [checkSet, evaluation.passed]),
        [[2, true]],
    );
    assert.equal(said.filter((message) => message.startsWith('Checks for this design')).length, 2);
});

test('checks frozen while the designer works count for its version, whoever tells', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    // The planner reads the message beside the designer, so the checks are newer than the ones the run began with.
    const freeze = (tall: number) => change(target, 'Make it ' + tall + ' mm tall', height(tall + ' mm tall', tall, tall));

    const { iterations, said, told } = await build(target, [140], {
        async adopt() {

            if (!(await $$experiment.get(target)).checkSet) await freeze(140);

            return 'same';
        },
    });

    assert.match(told[0], /height ≥120 mm/);
    assert.equal(said.filter((message) => message.startsWith('Checks for this design')).length, 2);
    assert.deepEqual(
        iterations.map(({ checkSet, evaluation }) => [checkSet, evaluation.passed]),
        [[2, true]],
    );

    // Nobody edits it this time, and the saved version still gets its verdict.
    const left = await build(target, [], { edit: () => freeze(160) });

    assert.deepEqual(
        left.iterations.map(({ checkSet, evaluation }) => [checkSet, evaluation.passed]),
        [
            [2, true],
            [3, false],
        ],
    );
    assert.equal(left.saved.tall, 140);
});

test('a design is saved without a verdict once the user dropped every target', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, { ...bookEnd, checks: bookEnd.checks.filter(({ metric }) => metric === 'height') });

    const { iterations, saved, built, told } = await build(target, [150], {
        async adopt() {

            await change(target, 'The height does not matter', height('height does not matter', null, null));

            return 'changed';
        },
    });

    assert.equal(built, true);
    assert.equal(told.length, 1);
    assert.deepEqual(iterations, []);
    assert.deepEqual(saved, { tall: 150, iterationId: undefined });
});

test('a finished design is kept when nobody knows whether its targets changed', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    let attempts = 0;

    // The first attempt misses. The words the user adds during the second one cannot be read.
    const { iterations, saved, built, told } = await build(target, [100, 120], { adopt: async () => (attempts++ ? 'unread' : 'same') });

    assert.equal(built, true);
    assert.equal(told.length, 2);
    assert.equal(iterations.length, 1);
    assert.deepEqual(saved, { tall: 120, iterationId: undefined });
});

test('a saved design counts again when the user returns to its targets', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    const first = await build(target, [120]);

    await change(target, 'Make it 140 mm tall', height('140 mm tall', 140, 140));

    const { iterations, saved, told } = await build(target, [130], {
        async adopt() {

            await change(target, 'No, 120 mm as before', height('120 mm as before', 120, 120));

            return 'changed';
        },
    });

    assert.equal(told.length, 1);
    assert.deepEqual(
        iterations.map(({ checkSet, evaluation }) => [checkSet, evaluation.passed]),
        [
            [undefined, true],
            [3, false],
        ],
    );
    assert.deepEqual(saved, { tall: 120, iterationId: first.saved.iterationId });
});

test('a design is compared with one whose checks stood in another order', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    const width = bookEnd.checks.slice(0, 2);

    const closest = await build(target, [118, 100, 100]);

    // The same targets once more, with the height first, so that every check has another ID.
    await $$experiment.freezeChecks(target, 1, { said: ['as before'], tests: { ...bookEnd, checks: [...bookEnd.checks.slice(2), ...width] } });

    const { saved } = await build(target, [90, 90, 90]);

    assert.deepEqual(saved, closest.saved);
});

test('a question asks nobody to repair a design that the changed checks cannot measure', { timeout: 30_000 }, async (t) => {

    const { target } = await planned(t, bookEnd);

    const first = await build(target, [120]);

    // The run that should have built the wheel was stopped, and now the user only asks something.
    await change(target, 'Build a wheel instead, 200 mm high', {
        changes: [
            { quote: '200 mm high', metric: 'height', atLeast: 200, atMost: 200 },
            { quote: 'a wheel instead', metric: 'width', atLeast: null, atMost: null },
        ],
        measured: { quote: 'a wheel instead', part: 'wheel', axis: 'z', driver: null },
    });

    const { told, said, saved, built } = await build(target, [120]);

    assert.equal(built, false);
    assert.equal(told.length, 1);
    assert.match(said.at(-1) ?? '', /no score for the changed checks.*wheel/);
    assert.deepEqual(saved, first.saved);
});
