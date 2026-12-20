import { z } from 'zod';

import { $$trial, $$harness } from '@repo/harness';
import { TrialZod, type DesignSource, type Trial } from '@repo/types';

import { engineeringAgent } from './engineering-agent.ts';

const choice = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('run'), hypothesis: z.string().min(1).max(500), operations: TrialZod.shape.program.shape.operations }),
    z.strictObject({ action: z.literal('inspect'), seconds: z.number().nonnegative() }),
    z.strictObject({ action: z.literal('finish'), reason: z.string().min(1).max(800) }),
]);

type Run = Awaited<ReturnType<typeof $$trial.run>>;
function measurements(run: Run) {

    return run.results.map(({ id, observed, time, passed }) => ({ id, observed, time, passed }));
}

export async function investigate(requirements: string, source: DesignSource, trial: Trial, baseline: Run, ask = engineeringAgent, sandbox = $$harness.createSandbox()) {

    const history: unknown[] = [];

    const probes: { run: Run; hypothesis: string }[] = [];

    const deadline = Date.now() + 240000;

    let current = baseline;

    for (let turn = 1; turn <= 3 && Date.now() < deadline; turn++) {

        const message = JSON.stringify({ turn, remainingDecisions: 4 - turn, trial, baseline: measurements(baseline), history });

        const reply = await ask(requirements, 'investigator', message, source, Math.max(1, deadline - Date.now()));

        if (typeof reply !== 'string') throw new Error('Expected investigation decision');

        if (Date.now() >= deadline) break;

        try {

            const decision = choice.parse(JSON.parse(reply));

            if (decision.action === 'finish') {

                history.push(decision);
                break;
            }

            if (decision.action === 'inspect') {

                const { config, frames } = current.simulation;

                const frame = frames[Math.round(decision.seconds / config.timeStep)];

                if (!frame) throw new Error('Time outside simulation');
                history.push({ decision, step: frame.step, transforms: frame.transforms, forces: frame.forces, velocities: frame.velocities });
                continue;
            }

            const next = TrialZod.parse({ ...trial, program: { ...trial.program, operations: decision.operations } });

            if ([baseline, ...probes.map((p) => p.run)].some((r) => JSON.stringify(r.program.operations) === JSON.stringify(next.program.operations)))
                throw new Error('Duplicate experiment');
            current = await $$trial.run(await $$trial.compile(sandbox, source, next), next);
            probes.push({ run: current, hypothesis: decision.hypothesis });
            history.push({ decision, results: measurements(current) });
        } catch (error) {

            history.push({ invalid: String(error).slice(0, 600) });
        }
    }

    return { history, probes };
}
