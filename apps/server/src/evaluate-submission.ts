import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { $$harness, $$trial } from '@repo/harness';
import { DesignSourceZod, TrialZod, type DesignSource, type Trial, DesignFormatError } from '@repo/types';

export function fingerprint(value: Trial | DesignSource) {

    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export async function evaluateSubmission(candidateFile: string, trialFile: string, expected: { candidate: string; acceptance: string }, sandbox = $$harness.createSandbox()) {

    const source = DesignSourceZod.parse(JSON.parse(await readFile(candidateFile, 'utf8')));

    const trial = TrialZod.parse(JSON.parse(await readFile(trialFile, 'utf8')));

    if (fingerprint(source) !== expected.candidate || fingerprint(trial) !== expected.acceptance) throw new DesignFormatError('Submission or frozen test changed');

    const design = await $$trial.compile(sandbox, source, trial);

    const final = await $$trial.run(design, trial);

    const controls = final.passed ? await $$trial.challenge(design, trial) : [];

    const { steps, timeStep } = final.simulation.config;

    const alternate = steps <= 6000 ? timeStep / 2 : timeStep * 2;

    const valid = TrialZod.safeParse({ ...trial, program: { ...trial.program, timeStep: alternate } });

    const sensitivity = final.passed && valid.success ? await $$trial.run(design, valid.data) : undefined;

    const status = !final.passed ? 'failed' : sensitivity?.passed && controls.length > 0 && controls.every((m) => m.failed.length > 0) ? 'passed' : 'inconclusive';

    return {
        final,
        sensitivity,
        verdict: { ...expected, passed: status === 'passed', status, results: final.results, controls, alternateTimeStep: alternate, alternateResults: sensitivity?.results },
    };
}
