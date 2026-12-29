import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { $$stress } from '@repo/physics';
import { gradeFor, gradeOf, judgeStress, type MeshData, type StressTest, type Vector3 } from '@repo/types';

import { $$stressTest, BusyError } from './index.ts';
import { aluminium, at, block, crane, doubtsIn, force, hold, near, type Point, prism, project, run, tube } from './stress-fixture.ts';

/** The same mesh with every group of triangles on vertices of its own, as the mesher gives the faces of a solid. */
function apart({ vertices, triangles }: MeshData, groupOf: (middle: Vector3) => number): MeshData {

    const found: Vector3[] = [];

    const own = new Map<string, number>();

    const moved = triangles.map((corners) => {

        const middle = at([0, 1, 2].map((k) => corners.reduce((sum, v) => sum + Object.values(vertices[v])[k] / 3, 0)) as [number, number, number]);

        return corners.map((v) => {

            const key = v + ' ' + groupOf(middle);

            if (!own.has(key)) own.set(key, found.push(vertices[v]) - 1);

            return own.get(key)!;
        }) as [number, number, number];
    });

    return { vertices: found, triangles: moved };
}

test('a deep cut in a thin plate makes it weaker, and a scratch only hides how high the stress gets there', () => {

    const bend = (thick: number, deep: number, cells: number) => {

        const low = thick - deep;

        const plate = prism(
            [[0, 0], [150, 0], [150, thick], [75.5, thick], [75.5, low], [75, low], [75, thick], [0, thick]], // prettier-ignore
            [[0, 0, 75, low], [0, low, 75, thick], [75, 0, 75.5, low], [75.5, 0, 150, low], [75.5, low, 150, thick]], // prettier-ignore
            100,
        );

        return doubtsIn(run(plate, { holds: [hold([0, low / 2, 50])], loads: [force([150, low / 2, 50], [0, -5, 0])] }, { cells }).figures);
    };

    // The plate is two cells thick in the first case and one in the second.
    assert.match(bend(5, 4.4, 6000), /gap of 0\.5 mm is too narrow/);
    assert.match(bend(2, 1.5, 6000), /gap of 0\.5 mm is too narrow/);
    assert.doesNotMatch(bend(5, 0.8, 6000), /gap of/);
});

test('a material gets a grade only when its name says enough', () => {

    const grades = {
        'Steel A572 Grade 50': 'steel-s235',
        'Steel grade 5.8': 'steel-s235',
        'Chromoly 4130': 'steel-s355',
        'Titanium grade 5': 'titanium-5',
        'Grade 2 titanium': 'titanium-2',
        'Aluminium bronze': 'brass',
        'Grey iron': 'cast-iron',
        'Marine plywood': 'plywood',
        'Marine grade stainless': 'stainless-316',
        'Glass filled nylon': 'nylon',
        'ABS plastic': 'abs',
        Hliník: 'aluminium-6061',
        'Hliníková zliatina': 'aluminium-6061',
        'EN AW-6082 T6': 'aluminium-6061',
        'Annealed 4140': 'steel-s355',
        'Carbon steel': 'steel-s235',
        'Carbon fibre laminate': 'carbon',
        // What a part is mostly made of counts, not its colour or what is mixed into it.
        'Steel reinforced concrete': 'concrete',
        Železobetón: 'concrete',
        'Titanium grey PLA': 'pla',
        'Carbon fibre ABS': 'abs',
        'Carbon black rubber': 'rubber',
        'Rubber coated steel': 'steel-s235',
        'Bronze anodised aluminium': 'aluminium-6061',
        'Glass bead blasted aluminium': 'aluminium-6061',
        // Sizes, colours and other numbers that are no grade.
        'Aluminium RAL 5010': 'aluminium-6061',
        'Aluminium sheet 1000 x 2000': 'aluminium-6061',
        'PLA 100% infill': 'pla',
        S235JR: 'steel-s235',
        'AISI 304 steel': 'stainless-304',
        '7075-T73': 'aluminium-6061',
        'Nehrdzavejúca oceľ': 'stainless-304',
        Edelstahlrohr: 'stainless-304',
        Ořech: 'oak',
        '  STEEL\n(painted) ': 'steel-s235',
    };

    for (const [name, id] of Object.entries(grades)) assert.equal(gradeFor(name)?.id, id, name);

    // The last ones name two materials, or a grade of who knows what.
    const unclear = ['Copper', 'PTFE plastic', 'Plastic', 'Steel grey plastic', 'Rubberwood', 'Fibreglass', 'Wood', 'Marine', '', 'Steel and glass', 'S235/S355 steel', 'Grade 5', 'steel '.repeat(10_000)]; // prettier-ignore

    // Weaker than the grade that its name would suggest.
    const weak = ['Aluminium 6063-T5', 'Pure aluminium', 'Čistý hliník', 'Aluminium 1050A', '6061-O', 'Die-cast aluminium', 'Liatina hliníková', 'Aluminium foam', 'Iron-filled PLA', 'Oak veneer MDF', 'Pórobetón']; // prettier-ignore

    // One word that nobody here knows is enough to say nothing.
    weak.push('Aluminium AA6063-T5', '6061 (T4)', 'Litý hliník', 'Aluminium geglüht', '20x20 aluminium', 'Aluminium\nannealed', 'Steel filled epoxy', 'Edelstahl-Optik', 'Foam covered in aluminium', 'Leather, titanium grey', 'PLA, 15 % výplň', 'Titanzink', 'Weicheisen', 'Glass wool', 'Recycled rubber'); // prettier-ignore

    // Only looks like metal, says how weak it is, or is weaker in the usual form.
    weak.push('Plastic painted steel', 'Foam finish aluminium', 'Aluminium 3003 x 2 mm', 'Stainless 430 x 2 mm', 'Aluminium UTS 100 MPa', 'C35 slab', 'Carbon plastic', 'Aluminium square tube 40x40x2', 'Hliníková rúrka', 'Aluminium 5754', 'CuZn10', 'Oak stained wood', 'A53 grade A', 'PLA Matte'); // prettier-ignore

    for (const name of [...unclear, ...weak]) assert.equal(gradeFor(name), undefined, name);
});

test('a brittle part is judged by its pull and its push', () => {

    const glass = gradeOf('glass')!;

    const { figures } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [-1000, 0, 0])] }, { strength: glass });

    assert.equal(figures.peakBy, 'push');
    near(figures.safety, glass.crushMPa! / 10, 0.3);
});

test('a face that only rests lets go where the load lifts it', () => {

    const mesh = block([0, 0, 0], [60, 40, 40]);

    const { figures } = run(mesh, { holds: [hold([30, 0, 20], 'rests')], loads: [{ id: 'push', kind: 'spot', on: [at([50, 40, 20])], force: at([0, -5000, 0]), radiusMm: 6 }] });

    const [{ forceN, touching }] = figures.reactions;

    near(forceN.y, 5000, 0.01);
    assert.ok(touching! > 0.3 && touching! < 0.8, 'touching ' + touching);

    assert.throws(() => run(mesh, { holds: [hold([30, 0, 20], 'rests')], loads: [force([30, 40, 20], [0, 10, 0])] }), /lifts|off/);
});

test('a setup that cannot work is refused with the reason', () => {

    const mesh = block([0, 0, 0], [60, 8, 20]);

    const end = force([60, 4, 10], [0, -50, 0]);

    assert.throws(() => run(mesh, { holds: [hold([-30, 4, 10])], loads: [end] }), /30 mm away from the part.*left face/);
    assert.throws(() => run(mesh, { holds: [hold([0, 4, 10], 'slides')], loads: [end] }), /Nothing stops the part from sliding/);
    assert.throws(() => run(mesh, { holds: [hold([60, 4, 10])], loads: [end] }), /held still/);
    assert.throws(() => run(mesh, { holds: [hold([0, 4, 10])], loads: [] }), /Nothing pushes/);
    assert.throws(() => run({ vertices: [at([0, 0, 0]), at([1, 0, 0]), at([0, 1, 0])], triangles: [[0, 1, 2]] }, { holds: [hold([0, 0, 0])], loads: [end] }), /no volume/);
});

test('a point a little off the part goes to the face that it must mean', () => {

    const locate = (mesh: MeshData, ...points: Point[]) => $$stress.locate(mesh, points.map(at));

    const bar = block([0, 0, 0], [100, 20, 20]);

    const [on, above, corner, far] = locate(bar, [50, 20, 10], [50, 24, 10], [50, 23, 22.5], [50, 30, 10]);

    assert.deepEqual([on.distanceMm, on.name], [0, 'top face']);
    assert.deepEqual([above.name, above.distanceMm, above.at], ['top face', 4, at([50, 20, 10])]);
    // Beyond an edge, both faces are equally near.
    assert.deepEqual([corner.at, far.at, far.distanceMm], [undefined, undefined, 10]);
    // What is a little beside a large part is far away from a small one.
    assert.equal(locate(block([0, 0, 0], [10, 10, 10]), [5, 13, 5])[0].at, undefined);
    // Inside a thin plate, nobody can tell which side is meant.
    assert.equal(locate(block([0, 0, 0], [80, 4, 80]), [40, 2, 40])[0].at, undefined);

    assert.throws(
        () => run(bar, { holds: [hold([0, 10, 10])], loads: [force([50, 25, 25], [0, -50, 0])] }),
        /away from the part\. The nearest are its .* face at .* and its .* face at /,
    );
});

test('the middle of a hole stands for its wall, also when the hole was drawn in two halves', () => {

    const pipe = tube(20, 8, 3);

    const halves = apart(pipe, ({ x, y, z }) => (z < 0.001 ? 0 : z > 0.007 ? 1 : Math.hypot(x, y) > 0.01 ? 2 : y > 0 ? 3 : 4));

    for (const mesh of [pipe, halves]) {

        assert.deepEqual(
            $$stress
                .faces(mesh)
                .map(({ kind }) => kind)
                .sort(),
            ['flat', 'flat', 'hole', 'round'],
        );

        const [middle, mouth] = $$stress.locate(mesh, [at([0, 0, 4]), at([0, 0, 8])]);

        assert.equal(middle.name, 'hole ø6 mm');
        near(Math.hypot(middle.at!.x, middle.at!.y), 3, 0.01);
        assert.equal(middle.at!.z, 4);
        // The face around it is just as near to a point in its mouth.
        assert.equal(mouth.at, undefined);
    }
});

test('the picture unpacks to the figures', () => {

    const { figures, field } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -100, 0])] });

    const bytes = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)).buffer;

    const position = new Uint16Array(bytes(field.position)),
        stress = new Uint16Array(bytes(field.stress)),
        move = new Int16Array(bytes(field.move)),
        triangles = new Uint16Array(bytes(field.triangles)),
        faces = new Uint16Array(bytes(field.faces));

    assert.equal(position.length, field.points * 3);
    assert.equal(stress.length, field.points);
    assert.equal(move.length, field.points * 3);
    assert.equal(triangles.length, faces.length * 3);
    assert.ok(triangles.every((v) => v < field.points));
    assert.ok(faces.every((face) => face < field.names.length));
    assert.equal(Math.max(...stress), 65535);
    near(field.reachMm, figures.deflectionMm, 0.001);

    // The far end moves down by the whole deflection.
    const end = move.findIndex((value, i) => i % 3 === 1 && value === Math.min(...move));

    near((field.low.x * 65535 + position[end - 1] * field.span.x) / 65535, 100, 0.001);
});

test('more load is judged without a new calculation', () => {

    const { figures } = run(block([0, 0, 0], [100, 10, 10]), { holds: [hold([0, 5, 5])], loads: [force([100, 5, 5], [0, -100, 0])] });

    const rules = { requiredSafety: 2, maxDeflectionMm: 0.3 };

    const once = judgeStress(rules, figures),
        twice = judgeStress(rules, figures, 2);

    assert.equal(once.passed, true);
    assert.equal(twice.passed, false);
    near(twice.safety, once.safety / 2, 1e-6);
    assert.deepEqual(
        twice.rules.filter(({ passed }) => !passed).map(({ id }) => id),
        ['strength', 'deflection'],
    );
    near(once.reach, 0.3 / figures.deflectionMm, 1e-6);
    assert.equal(once.rough, false);

    // The calculation is made for small movements, so a load that bends the part far takes its word away.
    const bent = judgeStress(rules, figures, 100);

    assert.deepEqual(
        bent.doubts.map(({ kind }) => kind),
        ['moves'],
    );
    assert.match(bent.doubts[0].text, /^The part moves by 20% of its size/);
});

test('a test follows the material of its part', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const first = (await $$stressTest.run(target, { id: 'everyday', ...setup })).report;

    const printed = structuredClone(crane);

    printed.parts[1].material = { ...aluminium, name: 'PLA', density: 1240 };
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(printed));

    const [{ stale, figures: _figures, fingerprint: _print, testedAt: _at, author: _author, ...saved }] = await $$stressTest.list(target);

    assert.equal(stale, true);

    const { report } = await $$stressTest.run(target, saved);

    assert.deepEqual([first.figures.strength.name, report.figures.strength.name], [gradeOf('aluminium-6061')!.name, gradeOf('pla')!.name]);
    assert.ok(report.figures.deflectionMm > 10 * first.figures.deflectionMm);
});

test('a new test of the agent replaces its oldest one when there is no room, and never one of a person', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const { report } = await $$stressTest.run(target, { id: 'mine', ...setup });

    const { stale: _stale, ...record } = report;

    const tests = [record, ...Array.from({ length: 23 }, (_, i) => ({ ...record, id: 'agent-' + i, author: 'agent' }))];

    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests }));

    await assert.rejects($$stressTest.run(target, { id: 'more', ...setup }), /24 stress tests/);
    await $$stressTest.run(target, { id: 'more', ...setup }, { author: 'agent' });

    const left = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([left.length, left[0], left[1], left.at(-1)], [24, 'mine', 'agent-1', 'more']);

    // Tests of a part that is gone are in nobody's list, so they go first.
    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests: tests.map((one, i) => (i === 5 ? { ...one, partId: 'old-arm' } : one)) }));
    await $$stressTest.run(target, { id: 'more', ...setup });

    const kept = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([kept.length, kept.includes('agent-4'), kept.at(-1)], [24, false, 'more']);

    // The agent tests unfinished models. A part that is missing there for a while costs a person nothing.
    await writeFile(join(target.root, 'crane', 'stress.json'), JSON.stringify({ tests: tests.map((one) => (one.id === 'mine' ? { ...one, partId: 'later' } : one)) }));
    await $$stressTest.run(target, { id: 'more', ...setup }, { author: 'agent' });

    const drafted = (await $$stressTest.list(target)).map(({ id }) => id);

    assert.deepEqual([drafted.length, drafted[0], drafted[1]], [24, 'mine', 'agent-1']);
});

test('tests are saved, reopened, marked as outdated and removed', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const { report, field } = await $$stressTest.run(target, { id: 'everyday', ...setup });

    assert.equal(report.stale, false);
    assert.equal(report.author, 'user');
    assert.ok(report.figures.safety > 2);

    // The same loads with another rule need no new calculation and keep one test.
    const again = await $$stressTest.run(target, { id: 'everyday', ...setup, requiredSafety: 3 }, { author: 'agent' });

    assert.equal(again.field, field);
    assert.deepEqual(
        (await $$stressTest.list(target)).map(({ id, requiredSafety, author, stale }) => [id, requiredSafety, author, stale]),
        // The agent has only repeated it.
        [['everyday', 3, 'user', false]],
    );
    assert.equal((await $$stressTest.open(target, 'everyday')).field, field);

    const painted = structuredClone(crane);

    painted.parts[1].material.color = '#ff0000';
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(painted));
    assert.equal((await $$stressTest.list(target))[0].stale, false);

    // A result from before the calculation changed.
    const path = join(target.root, 'crane', 'stress.json');

    const current = await readFile(path, 'utf8');

    await writeFile(path, current.replace(/"fingerprint":\s*"[^"]+"/, '"fingerprint":"older"'));
    assert.equal((await $$stressTest.list(target))[0].stale, true);
    await writeFile(path, current);

    painted.parts[1].mesh = block([-10, 0, -10], [150, 6, 10]);
    await writeFile(join(target.root, 'crane', 'preview.json'), JSON.stringify(painted));
    assert.equal((await $$stressTest.list(target))[0].stale, true);
    await assert.rejects($$stressTest.open(target, 'everyday'), /changed since/);

    await $$stressTest.remove(target, 'everyday');
    assert.deepEqual(await $$stressTest.list(target), []);
    assert.deepEqual((await readdir(join(target.root, 'crane'))).sort(), ['preview.json', 'stress.json']);
});

test('two tests saved at once are both kept, and a broken one does not hide the rest', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'stand');

    await Promise.all(['one', 'two'].map((id) => $$stressTest.run(target, { id, ...setup })));

    const path = join(target.root, 'crane', 'stress.json');

    const { tests } = JSON.parse(await readFile(path, 'utf8'));

    assert.deepEqual(tests.map(({ id }: StressTest) => id).sort(), ['one', 'two']);

    await writeFile(path, JSON.stringify({ tests: [{ id: 'old' }, ...tests] }));
    assert.equal((await $$stressTest.list(target)).length, 2);

    // It may come from a newer version of the app, so it stays in the file.
    await $$stressTest.remove(target, 'one');
    assert.deepEqual(
        JSON.parse(await readFile(path, 'utf8')).tests.map(({ id }: StressTest) => id),
        ['two', 'old'],
    );

    for (const content of ['', '{"tests":[', '{}', 'null']) {

        await writeFile(path, content);
        assert.deepEqual(await $$stressTest.list(target), []);
        await $$stressTest.run(target, { id: 'new', ...setup });
        assert.equal((await $$stressTest.list(target)).length, 1);
    }

    // What was in it is not lost.
    assert.ok((await readdir(join(target.root, 'crane'))).some((name) => name.startsWith('stress.json.damaged-')));
});

test('a test can be called off, and a missing grade is asked for', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'load');

    await assert.rejects($$stressTest.run(target, { id: 'load', ...setup }), /Mystery.*Pick a grade/);
    await assert.rejects($$stressTest.run(target, { id: 'load', ...setup, grade: 'pla' }, { signal: AbortSignal.timeout(50) }), { name: 'TimeoutError' });
    assert.deepEqual(await $$stressTest.list(target), []);

    const { report } = await $$stressTest.run(target, { id: 'load', ...setup, grade: 'pla', allowance: 0.5 });

    assert.equal(report.figures.strength.name, gradeOf('pla')!.name);
    near(report.figures.strength.limitMPa, gradeOf('pla')!.limitMPa / 2, 1e-6);
});

test('a full queue of tests still has places for the team', async (t) => {

    const target = await project(t);

    const { needsGrade: _, ...setup } = await $$stressTest.suggest(target, 'arm');

    const controller = new AbortController();

    // Each asks for something else, because equal tests share one answer.
    const run = (index: number, isTeam: boolean) =>
        $$stressTest.run(target, { id: 'test-' + index, ...setup, allowance: 0.5 + index / 1000 }, { signal: controller.signal, isTeam });

    // Two work at most and six wait, so this is more than the others may have.
    const others = Array.from({ length: 9 }, (_, index) => run(index, false));

    await assert.rejects(Promise.race(others), BusyError);

    const team = run(20, true).then(
        () => 'tested',
        (error: Error) => error.message,
    );

    // Whoever asks later is told at once that there is no room. After two of them the team has its place, so nobody has to wait for a whole test.
    for (const index of [21, 22]) await Promise.race([team, run(index, false).catch(() => undefined)]);

    controller.abort(new Error('enough'));
    assert.match(await team, /^(tested|enough)$/);
    await Promise.allSettled(others);
});
