import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { $$harness, $$stressTest } from '@repo/harness';
import { DesignPreviewZod, grades } from '@repo/types';

import { openDesignTools, reference } from './design-tools-fixture.ts';

const root = await mkdtemp(join(tmpdir(), 'design-tools-'));

afterAll(() => rm(root, { recursive: true, force: true }));

const setup = () => openDesignTools(root);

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

    const { call, workspace, target, stressTests } = await setup();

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

    // On an axle that got shorter the user pointed beside the part. Only the user can say what that means now.
    const cut = (length: number) => writeFile(join(workspace, 'design.ts'), source.design.replace('5, 40, [0, 0, -20]', '5, ' + length + ', [0, 0, -' + length / 2 + ']'));

    await cut(34);
    expect((await call('stress_test', { part: 'axle', name: 'Tip load' })).text).toContain('3 mm away from the part');
    await cut(40);

    // An easier target makes another test. The one that failed stays as the user set it up.
    expect((await call('stress_test', { part: 'axle', name: 'Tip load', required_safety: 2 })).isError).toBeUndefined();
    expect(await stressTests()).toMatchObject([
        { id: 'test-1', requiredSafety: 10, author: 'user' },
        { name: 'Tip load', requiredSafety: 2, author: 'agent' },
    ]);

    // That one is the agent's own, so it follows the axle.
    await cut(34);
    expect(JSON.parse((await call('stress_test', { part: 'axle', name: 'Tip load' })).text).adjusted).toEqual([
        'Hold 1 points at (0, 0, -20), 3 mm off the part. It was moved to its back face at (0, 0, -17).',
        'Load 1 points at (0, 0, 20), 3 mm off the part. It was moved to its front face at (0, 0, 17).',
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

    // A point beside the post is meant for the face behind it, and the answer says so in the model's coordinates.
    const beside = JSON.parse((await call('stress_test', { part: 'bar', holds: [{ on: [[195, 46, 5]] }], loads: [{ ...push, on: [[195, 154, 5]], label: 'Hand' }] })).text);

    expect(beside.adjusted).toEqual([
        'Hold 1 points at (195, 46, 5), 4 mm off the part. It was moved to its bottom face at (195, 50, 5).',
        '“Hand” points at (195, 154, 5), 4 mm off the part. It was moved to its top face at (195, 150, 5).',
    ]);
    within(beside.peak.mpa, answer.peak.mpa, 0.001);
    expect(answer.adjusted).toBeUndefined();

    // Reasons for a refusal name the places of the model too.
    expect((await call('stress_test', { part: 'bar', holds: [{ on: [[195, 20, 5]] }], loads: [push] })).text).toMatch(
        /at \(195, 20, 5\), which is 30 mm away.*its bottom face at \(19\d\.\d, 50, /,
    );

    // A foot that slides leaves the post free, so the suggested support steps in and the answer says why.
    const slides = await call('stress_test', { part: 'bar', name: 'Free', holds: [{ on: [[195, 50, 5]], kind: 'slides', label: 'Foot' }], loads: [push] });

    expect(slides.isError).toBeUndefined();
    expect(JSON.parse(slides.text).adjusted).toEqual([expect.stringMatching(/^Nothing stops the part from sliding along the X axis with these holds, so .*\.$/)]);
    expect((await stressTests()).at(-1)!.holds.some(({ kind }) => kind === 'fixed')).toBe(true);
    // The user reads the short line only.
    expect(slides.detail).toEndWith(' · supports changed');

    // With a push on the only face that could be bolted there is nothing left to try.
    const free = await call('stress_test', { part: 'bar', holds: [{ on: [[195, 50, 5]], kind: 'slides' }], loads: [{ on: [[195, 50, 5]], force: [100, 0, 0] }] });

    expect(free).toMatchObject({ isError: true, text: expect.stringContaining('sliding along the X axis') });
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
