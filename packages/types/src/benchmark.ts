import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { ExperimentInputZod } from './experiment.ts';
import { EvaluationResultZod, TestPlanZod } from './evaluation.ts';

export const BenchmarkFixtureZod = z
    .strictObject({
        id: IdentifierZod,
        design: z.string().min(1),
        assembly: z.string().min(1),
        expect: z.enum(['pass', 'fail']),
        fails: z.array(IdentifierZod).max(20).optional(),
    })
    .superRefine((fixture, ctx) => {

        if (fixture.expect === 'fail' && !fixture.fails?.length) ctx.addIssue({ code: 'custom', message: 'Failing fixtures must name the expected failed checks' });

        if (fixture.expect === 'pass' && fixture.fails?.length) ctx.addIssue({ code: 'custom', message: 'Passing fixtures cannot list failed checks' });
    });
export type BenchmarkFixture = z.infer<typeof BenchmarkFixtureZod>;

export const BenchmarkChallengeZod = z
    .strictObject({
        id: IdentifierZod,
        brief: z.string().trim().min(1).max(500),
        input: ExperimentInputZod,
        tests: TestPlanZod.optional(),
        fixtures: z.array(BenchmarkFixtureZod).min(1).max(12),
    })
    .superRefine((challenge, ctx) => {

        if (new Set(challenge.fixtures.map((fixture) => fixture.id)).size !== challenge.fixtures.length) ctx.addIssue({ code: 'custom', message: 'Duplicate fixture ID' });

        if (challenge.input.objectives.length && challenge.tests) ctx.addIssue({ code: 'custom', message: 'Use either frozen objectives or a test plan, not both' });

        if (!challenge.input.objectives.length && !challenge.tests?.checks.length) ctx.addIssue({ code: 'custom', message: 'A challenge needs frozen objectives or test checks' });

        if (!challenge.input.task.simulation && !challenge.tests) ctx.addIssue({ code: 'custom', message: 'A challenge needs a simulation config or test plan' });

        if (challenge.input.task.simulation && challenge.tests) ctx.addIssue({ code: 'custom', message: 'Use either a simulation config or a test plan, not both' });

        const objectiveIds = new Set(
            challenge.input.objectives.length ? challenge.input.objectives.map((objective) => objective.id) : (challenge.tests?.checks.map((_, index) => 'test-' + index) ?? []),
        );

        for (const fixture of challenge.fixtures) {

            for (const id of fixture.fails ?? []) {

                if (!objectiveIds.has(id)) ctx.addIssue({ code: 'custom', message: 'Unknown failed check ' + id });
            }
        }
    });
export type BenchmarkChallenge = z.infer<typeof BenchmarkChallengeZod>;

export const BenchmarkRunZod = z.object({
    challengeId: IdentifierZod,
    fixtureId: IdentifierZod,
    expect: z.enum(['pass', 'fail']),
    matched: z.boolean(),
    evaluation: EvaluationResultZod,
});
export type BenchmarkRun = z.infer<typeof BenchmarkRunZod>;
