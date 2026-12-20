import { $$trialEvaluation } from '@repo/evaluation';
import { DesignFormatError, TrialZod, type CompiledDesign, type Trial, type ExperimentOperation, type DesignSource, type EnvironmentObject } from '@repo/types';
import { $$cad } from '@repo/cad';

import { $$program } from './program.ts';

import type { DesignSandbox } from './harness.ts';

function parse(text: string) {

    const start = text.indexOf('{'),
        end = text.lastIndexOf('}');

    if (start < 0 || end <= start || text.length > 32000) throw new DesignFormatError('Expected a bounded JSON trial');

    return TrialZod.parse(JSON.parse(text.slice(start, end + 1)));
}

function hasNestedSpawn(op: ExperimentOperation): boolean {

    return op.type === 'repeat' && op.operations.some((child) => child.type === 'spawn' || hasNestedSpawn(child));
}

async function compile(sandbox: DesignSandbox, source: DesignSource, trial: Trial) {

    const objects: EnvironmentObject[] = [...trial.environment.objects];

    let started = false;

    for (const op of trial.program.operations) {

        if (hasNestedSpawn(op)) throw new DesignFormatError('Spawn bodies once before the schedule');

        if (op.type !== 'spawn') {

            started = true;
            continue;
        }

        if (started) throw new DesignFormatError('Place workpieces before actuation');
        objects.push({ id: op.partId, shape: { type: 'box', size: op.size }, transform: { position: op.position, rotation: { x: 0, y: 0, z: 0, w: 1 } } });
    }

    const ids = [...objects.map((o) => o.id), ...source.assembly.parts.map((p) => p.id)];

    if (new Set(ids).size !== ids.length) throw new DesignFormatError('Duplicate scene identifiers');

    return inspect(sandbox, source, objects);
}

async function inspect(sandbox: DesignSandbox, source: DesignSource, objects: EnvironmentObject[] = []) {

    const design = await sandbox.compile(source, undefined, objects);

    const { warnings } = $$cad.inspectDesign(design);

    if (warnings.length) throw new DesignFormatError(warnings.slice(0, 8).join(' '));

    return design;
}

async function run(design: CompiledDesign, trial: Trial) {

    const { program, environment, checks } = trial;

    const simulation = await $$program.run({ design, environment, program });

    const results = $$trialEvaluation.evaluate(checks, simulation);

    return { design, program, environment, simulation, results, passed: results.every((r) => r.passed) };
}

function disable(operations: ExperimentOperation[]): ExperimentOperation[] {

    return operations.flatMap((op): ExperimentOperation[] => {

        if (op.type === 'drive' || op.type === 'servo' || op.type === 'release') return [];

        if (op.type === 'repeat') {

            const remaining = disable(op.operations);

            return remaining.length ? [{ ...op, operations: remaining }] : [];
        }

        return [op];
    });
}

async function challenge(design: CompiledDesign, trial: Trial) {

    const disabled = structuredClone(design);

    for (const joint of disabled.joints) if (joint.type === 'revolute') delete joint.motor;

    const operations = disable(trial.program.operations);

    const variants = [{ name: 'Actuator disabled', operations }];

    const sequence = trial.program.operations;

    // Suppress only the final repeated stroke. Reissue the preceding open target
    // so that no prior closing command continues to drive the carriage.
    const last = sequence.at(-1);

    function omitStroke(ops: ExperimentOperation[]) {

        const first = ops.find((op) => op.type === 'servo' && op.target !== 0);

        if (first?.type !== 'servo') return;

        const stroke = ops.findLastIndex((op) => op.type === 'servo' && op.jointId === first.jointId && op.target === first.target);

        if (!ops.slice(stroke + 1).some((op) => op.type === 'servo' && op.jointId === first.jointId && op.target === 0)) return;

        return ops.map((op, i) => (i === stroke ? { ...first, target: 0 } : op));
    }

    if (last?.type === 'repeat' && last.count > 1) {

        const omitted = omitStroke(last.operations);

        if (omitted && sequence.length + omitted.length <= 24)
            variants.push({ name: 'Last stroke omitted', operations: [...sequence.slice(0, -1), { ...last, count: last.count - 1 }, ...omitted] });
    } else if (sequence.filter((op) => op.type === 'servo' && op.target !== 0).length >= 2) {

        const omitted = omitStroke(sequence);

        if (omitted) variants.push({ name: 'Last stroke omitted', operations: omitted });
    }

    const reports = [];

    for (const variant of variants) {

        const result = await run(variant === variants[0] ? disabled : design, { ...trial, program: { ...trial.program, operations: variant.operations } });

        reports.push({ name: variant.name, failed: result.results.filter((r) => !r.passed).map((r) => r.id) });
    }

    return reports;
}

export const $$trial = { parse, inspect, compile, run, challenge } as const;
