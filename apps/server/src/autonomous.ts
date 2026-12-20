import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { $$harness, $$experiment, $$trial } from '@repo/harness';
import { DesignFormatError, type Trial, type DesignSource } from '@repo/types';

import { evaluateSubmission, fingerprint } from './evaluate-submission.ts';
import { investigate } from './investigate.ts';
import { recordTrial, saveRecording } from './trial-recording.ts';
import { engineeringAgent } from './engineering-agent.ts';
import { writeReplay } from './experiment-replay.ts';

export async function develop(requirements: string, output: string, initial?: DesignSource, ask = engineeringAgent, sandbox = $$harness.createSandbox()) {

    await mkdir(output, { recursive: false });

    const save = (file: string, value: unknown) => writeFile(join(output, file + '.json'), JSON.stringify(value, null, 2), { flag: 'wx' });

    await save('brief', { requirements });

    let source = initial;

    let feedback = 'Design the mechanism. Include operating directions and stable IDs. Do not write tests.';

    let acceptance: string | undefined;

    let development: Trial | undefined;

    const recordings: Parameters<typeof writeReplay>[1] = [];

    const snapshots: ReturnType<typeof recordTrial>[] = [];

    let proposal = 0;

    async function publish() {

        await saveRecording(output, requirements, snapshots);
        await writeReplay(join(output, 'replay.html'), recordings);
    }

    async function plan(role: 'planner' | 'reviewer', candidate: DesignSource, reason = '') {

        for (let retry = 0; retry < 3; retry++) {

            const response = await ask(requirements, role, (role === 'planner' ? 'Design development tests.' : 'Independently define final acceptance tests.') + reason, candidate);

            if (typeof response !== 'string') throw new Error('Expected trial text');

            try {

                const trial = $$trial.parse(response);

                await $$trial.run(await $$trial.compile(sandbox, candidate, trial), trial);

                return trial;
            } catch (error) {

                const detail = String(error).slice(0, 1200);

                await save('invalid-' + role + '-' + ++proposal, { retry, detail });

                if (retry === 2) throw new Error('Unable to bind ' + role + ' experiment', { cause: error });
                reason = ' Repair invalid test specification: ' + detail + ' Previous proposal: ' + response.slice(0, 12000);
            }
        }

        throw new Error('No valid experiment');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {

        console.log('Design attempt', attempt);

        try {

            if (!source || attempt > 1) {

                const draft = await ask(requirements, 'designer', feedback, source);

                if (typeof draft === 'string') throw new DesignFormatError('Expected CAD files');
                source = draft;
            }

            const candidate = fingerprint(source);

            await save('candidate-' + attempt, source);
            await $$trial.inspect(sandbox, source);

            if (!acceptance) {

                const frozen = await plan('reviewer', source);

                acceptance = fingerprint(frozen);
                await save('acceptance', frozen);
                await save('freeze', { acceptance });
            }

            development ??= await plan('planner', source);

            for (let revision = 1; revision <= 3; revision++) {

                const trial = development;

                const design = await $$trial.compile(sandbox, source, trial);

                const run = await $$trial.run(design, trial);

                const key = 'development-' + attempt + '-' + revision;

                const failures = run.results.filter((r) => !r.passed);

                const mutations = run.passed ? await $$trial.challenge(design, trial) : [];

                await save(key, { trial, results: run.results, mutations });

                const summary = run.results.length - failures.length + ' / ' + run.results.length + ' development checks passed';

                console.log(summary);

                const survivors = mutations.filter((m) => !m.failed.length);

                if (survivors.length) {

                    if (revision === 3) throw new Error('Inconclusive tests: disabled operation went undetected');
                    development = await plan(
                        'planner',
                        source,
                        ' Strengthen the previous program. These defects passed: ' + JSON.stringify(survivors) + ' Previous trial: ' + JSON.stringify(trial),
                    );
                    continue;
                }

                const report = mutations.map((m) => m.name + ' failed ' + m.failed.length + ' checks').join('. ') || 'Awaiting diagnosis';

                const index = snapshots.length;

                snapshots.push(recordTrial(run, 'Development ' + attempt, summary, report));
                recordings.push({ ...run, summary, diagnosis: report });
                await publish();

                const { history, probes } = await investigate(requirements, source, trial, run, ask, sandbox);

                await save('investigation-' + attempt, history);

                for (const [offset, probe] of probes.entries()) {

                    const detail = probe.run.results.filter((r) => r.passed).length + ' / ' + probe.run.results.length + ' diagnostic checks passed';

                    snapshots.push(recordTrial(probe.run, 'Probe ' + attempt + '.' + (offset + 1), detail, probe.hypothesis));
                    recordings.push({ ...probe.run, summary: detail, diagnosis: probe.hypothesis });
                }

                if (probes.length) await publish();

                if (failures.length) {

                    const evidence = JSON.stringify({ program: trial.program, failures, history });

                    const diagnosis = await ask(requirements, 'repair', evidence, source);

                    if (typeof diagnosis !== 'string') throw new Error('Missing diagnosis');
                    await save('diagnosis-' + attempt, { diagnosis });
                    recordings[index].diagnosis = diagnosis;
                    snapshots[index].diagnosis = diagnosis;
                    await publish();
                    feedback = 'Repair the design. Keep all IDs and the operating protocol. ' + diagnosis + ' ' + evidence;
                    break;
                }

                try {

                    const { final, sensitivity, verdict } = await evaluateSubmission(
                        join(output, 'candidate-' + attempt + '.json'),
                        join(output, 'acceptance.json'),
                        { candidate, acceptance },
                        sandbox,
                    );

                    const { passed, controls } = verdict;

                    await save('verdict', { attempt, ...verdict });
                    recordings.push({
                        ...final,
                        summary: 'Frozen evaluation · ' + verdict.status,
                        diagnosis:
                            final.results
                                .filter((r) => !r.passed)
                                .map((r) => r.id + ' observed ' + r.observed + ' vs ' + r.target)
                                .join(', ') || controls.map((m) => m.name + ' failed ' + m.failed.length + ' checks').join('. '),
                    });

                    const entry = recordings[recordings.length - 1];

                    snapshots.push(recordTrial(final, 'Independent evaluation', entry.summary, entry.diagnosis));

                    if (sensitivity) {

                        const summary = 'Timestep sensitivity · ' + (sensitivity.passed ? 'passed' : 'failed');

                        const diagnosis = 'Same frozen checks at ' + verdict.alternateTimeStep * 1000 + ' ms per step.';

                        snapshots.push(recordTrial(sensitivity, 'Timestep sensitivity', summary, diagnosis));
                        recordings.push({ ...sensitivity, summary, diagnosis });
                    }

                    await publish();

                    return passed;
                } catch (error) {

                    if (!(error instanceof DesignFormatError)) throw error;
                    await save('verdict', { attempt, passed: false, status: 'inconclusive', reason: 'Acceptance could not be evaluated', detail: error.message });

                    return false;
                }
            }
        } catch (error) {

            if (!(error instanceof DesignFormatError)) {

                await save('verdict', {
                    passed: false,
                    status: 'inconclusive',
                    reason: 'Experiment could not complete',
                    detail: error instanceof Error ? error.name : 'Unknown error',
                });
                throw error;
            }

            feedback = 'Repair the CAD validation failure: ' + error.message;
            await save('validation-' + attempt, { feedback });
        }
    }

    await save('verdict', { passed: false, reason: 'Design budget exhausted' });

    return false;
}

if (import.meta.main) {

    const [requirements, output, seed, frozen] = Bun.argv.slice(2);

    if (!requirements?.trim() || !output) throw new Error('Provide a brief, a new output directory and optionally a CAD directory');

    const frozenText = frozen ? await Bun.file(frozen).text() : undefined;

    if (frozenText !== undefined) $$trial.parse(frozenText);

    const passed = await develop(requirements, output, seed && seed !== '-' ? await $$experiment.readDraft(seed) : undefined, async (brief, role, message, source, timeoutMs) => {

        if (role === 'reviewer' && frozenText !== undefined) return frozenText;

        return engineeringAgent(brief, role, message, source, timeoutMs);
    });

    console.log(passed ? 'Frozen checks passed' : 'No accepted candidate');

    if (!passed) process.exitCode = 1;
}
