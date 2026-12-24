import { test } from 'node:test';
import assert from 'node:assert/strict';

import { $$cad } from '@repo/cad';
import { $$evaluation, $$metrics } from '@repo/evaluation';
import { CompiledDesignZod, type CompiledDesign, type SimulationResult, type TestPlan, type Transform } from '@repo/types';

import { summarizeDesign } from './summary.ts';

process.env.CAD_RUNTIME ??= 'process';

const upright = { x: 0, y: 0, z: 0, w: 1 };

const quarter = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };

const placed = (rotation: Transform['rotation']): Transform => ({ position: { x: 0, y: 0, z: 0 }, rotation });

/** A wheel of 60 mm, one that is 0.05 mm too small and one that is 0.05 mm too large, as drawn and on their side. */
const wheels = $$cad.compileDesign($$cad.initialize(), {
    design: `import { makeCylinder } from 'replicad';
export function design() {
    const wheel = (diameter: number) => makeCylinder(diameter / 2, 8, [0, 0, -4]);
    const exact = wheel(60);
    const small = wheel(59.95);
    const large = wheel(60.05);
    return { exact, small, large };
}`,
    assembly: {
        version: 1,
        name: 'Wheels',
        joints: [],
        parts: ['exact', 'small', 'large'].flatMap((geometry) =>
            [upright, quarter].map((rotation) => ({
                id: geometry + (rotation === quarter ? '-turned' : ''),
                name: geometry,
                geometry,
                motion: 'fixed' as const,
                material: { name: 'Steel', density: 7850, friction: 0.3 },
                transform: placed(rotation),
            })),
        ),
    },
});

/** The verdict on exact sizes in millimetres, which the planner writes as two checks with the same target. */
function judge(design: CompiledDesign, part: string, target: Record<'width' | 'height' | 'depth', number>) {

    const transforms = Object.fromEntries(design.parts.map(({ id, transform }) => [id, transform]));

    const result: SimulationResult = { config: { timeStep: 0.1, steps: 1 }, frames: [0, 1].map((step) => ({ step, transforms, measurements: [] })) };

    const checks = (['width', 'height', 'depth'] as const).flatMap((metric) =>
        (['atLeast', 'atMost'] as const).map((operator): TestPlan['checks'][number] => ({ metric, operator, target: target[metric] })),
    );

    result.frames[1].measurements.push(...$$metrics.measure(design, result, { seconds: 0.1, part, axis: 'z', driver: null, checks, unsupported: [] }));

    const evaluation = $$evaluation.evaluate(
        result,
        checks.map((check) => ({ id: check.metric + ' ' + check.operator, unit: 'mm', ...check })),
    );

    return evaluation.passed ? [] : evaluation.failures.map(({ objectiveId }) => objectiveId);
}

const asDrawn = { width: 60, height: 60, depth: 8 };

const onItsSide = { width: 60, height: 8, depth: 60 };

test('a wheel with the exact size passes, as drawn and turned by 90°', { timeout: 60_000 }, async () => {

    const design = await wheels;

    assert.deepEqual(judge(design, 'exact', asDrawn), []);
    assert.deepEqual(judge(design, 'exact-turned', onItsSide), []);
});

test('a wheel that is 0.05 mm off fails on the side it misses', { timeout: 60_000 }, async () => {

    const design = await wheels;

    assert.deepEqual(judge(design, 'small', asDrawn), ['width atLeast', 'height atLeast']);
    assert.deepEqual(judge(design, 'small-turned', onItsSide), ['width atLeast', 'depth atLeast']);
    assert.deepEqual(judge(design, 'large', asDrawn), ['width atMost', 'height atMost']);
    assert.deepEqual(judge(design, 'large-turned', onItsSide), ['width atMost', 'depth atMost']);
});

test('the agent reads the size that the checks measure', { timeout: 60_000 }, async () => {

    const { parts, sizeMm } = summarizeDesign(await wheels);

    const sizeOf = (id: string) => parts.find((part) => part.id === id);

    assert.deepEqual(sizeOf('exact')?.sizeMm, [60, 60, 8]);
    assert.deepEqual(sizeOf('exact-turned')?.sizeMm, [60, 60, 8]);
    assert.deepEqual(sizeOf('exact-turned')?.boundsMm, { min: [-30, -4, -30], max: [30, 4, 30] });
    assert.deepEqual(sizeOf('small')?.sizeMm, [59.95, 59.95, 8]);
    // Four digits are enough here.
    assert.deepEqual(sizeMm, [60.05, 60.05, 60.05]);
});

test('a design saved without exact sizes opens and keeps the size of its mesh', { timeout: 60_000 }, async () => {

    const design = await wheels;

    const older = CompiledDesignZod.parse(JSON.parse(JSON.stringify({ ...design, parts: design.parts.map(({ extent: _, ...part }) => part) })));

    assert.ok(older.parts.every((part) => part.extent === undefined));

    const { mesh } = older.parts[0];

    const [low, high] = [Math.min, Math.max].map((pick) => mesh.vertices.reduce((found, { y }) => pick(found, y), 0));

    assert.ok((high - low) * 1000 < 59.99);
    assert.deepEqual(judge(older, 'exact', asDrawn), ['height atLeast']);
    assert.deepEqual(summarizeDesign(older).parts[0].sizeMm, [60, Number(((high - low) * 1000).toPrecision(4)), 8]);
});
