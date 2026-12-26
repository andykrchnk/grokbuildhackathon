import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { PhysicalMeasurementZod } from './simulation.ts';

export const ObjectiveZod = z.object({ id: IdentifierZod, metric: IdentifierZod, operator: z.enum(['atLeast', 'atMost']), target: z.number(), unit: z.string().min(1) }).readonly();
export type Objective = z.infer<typeof ObjectiveZod>;

export const ObjectivesZod = z
    .array(ObjectiveZod)
    .min(1)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate objective ID')
    .readonly();
export type Objectives = z.infer<typeof ObjectivesZod>;

/** The objectives of an experiment, which has none while nobody named a target. */
export const AnyObjectivesZod = z.union([ObjectivesZod, z.tuple([]).readonly()]);
export type AnyObjectives = z.infer<typeof AnyObjectivesZod>;

export const MetricsZod = z.array(PhysicalMeasurementZod);
export type Metrics = z.infer<typeof MetricsZod>;

export const FailureDiagnosticZod = z.object({
    objectiveId: IdentifierZod,
    reason: z.string().min(1),
    requirement: z.string().min(1).optional(),
    metric: IdentifierZod.optional(),
    operator: z.enum(['atLeast', 'atMost']).optional(),
    expected: z.number().optional(),
    measured: z.number().nullable().optional(),
    unit: z.string().min(1).optional(),
    time: z.number().nonnegative().optional(),
    step: z.int().nonnegative().optional(),
    phase: IdentifierZod.optional(),
    parts: z.array(IdentifierZod).max(16).optional(),
    events: z.array(z.string().trim().min(1).max(240)).max(12).optional(),
});
export type FailureDiagnostic = z.infer<typeof FailureDiagnosticZod>;

export const EvaluationResultZod = z.discriminatedUnion('passed', [
    z.object({ passed: z.literal(true), metrics: MetricsZod }),
    z.object({ passed: z.literal(false), metrics: MetricsZod, failures: z.array(FailureDiagnosticZod).min(1) }),
]);
export type EvaluationResult = z.infer<typeof EvaluationResultZod>;

export const testUnits = {
    sweep: 'deg',
    cycles: 'cycles',
    returnError: 'deg',
    jointGap: 'mm',
    turns: 'turns',
    reverseTravel: 'deg',
    travel: 'm',
    displacement: 'm',
    width: 'mm',
    height: 'mm',
    depth: 'mm',
    partCount: 'parts',
    speed: 'm/s',
    angularSpeed: 'rad/s',
    acceleration: 'm/s²',
    maximumTilt: 'deg',
    forwardDistance: 'm',
    lateralDrift: 'm',
    motorTorque: 'N·m',
    motorWork: 'J',
    period: 's',
} as const;

/** What a check is about where that is not the measured part of its plan: the part that drives it, or the whole design. */
export const testSubjects: Partial<Record<keyof typeof testUnits, 'driver' | 'design'>> = {
    turns: 'driver',
    reverseTravel: 'driver',
    partCount: 'design',
    jointGap: 'design',
    motorTorque: 'design',
    motorWork: 'design',
};

const TestMetricZod = z.enum(Object.keys(testUnits) as (keyof typeof testUnits)[]);

const TargetZod = z.number().min(-1e6).max(1e6);

const SecondsZod = z.number().min(0.1).max(30);

const UnsupportedZod = z.string().trim().min(1).max(240);

/** Which part a test follows, about which axis, and what drives it. */
const measuredShape = { part: IdentifierZod, axis: z.enum(['x', 'y', 'z']), driver: IdentifierZod.nullable() };

/** The parts the checks of a plan are about. */
export const MeasuredPartsZod = z.object({ part: IdentifierZod, driver: IdentifierZod.nullable() });
export type MeasuredParts = z.infer<typeof MeasuredPartsZod>;

export const TestPlanZod = z
    .strictObject({
        seconds: SecondsZod,
        ...measuredShape,
        checks: z.array(z.strictObject({ metric: TestMetricZod, operator: z.enum(['atLeast', 'atMost']), target: TargetZod })).max(20),
        // A first plan has a few. Later messages add theirs.
        unsupported: z.array(UnsupportedZod).max(40),
    })
    .superRefine(({ checks, driver, part }, ctx) => {

        if (checks.some((c) => ['cycles', 'returnError', 'reverseTravel', 'turns'].includes(c.metric)) && (!driver || driver === part))
            ctx.addIssue({ code: 'custom', message: 'Specify a separate rotary driver' });

        if (checks.some((c) => c.metric === 'cycles') && !checks.some((c) => c.metric === 'sweep' && c.operator === 'atLeast' && c.target > 0))
            ctx.addIssue({ code: 'custom', message: 'Specify minimum sweep for complete cycles' });
    });
export type TestPlan = z.infer<typeof TestPlanZod>;

/** The user's own words. */
const QuoteZod = z.string().trim().min(1).max(240);

/**
 * What a later message changes in the frozen checks, as the planner read it. Every change names the words that ask for it.
 * The harness merges it into the checks, so whatever is not in here stays.
 */
export const CheckChangesZod = z.strictObject({
    /** Both bounds of a metric as they are after the message; null for none. */
    changes: z.array(z.strictObject({ quote: QuoteZod, metric: TestMetricZod, atLeast: TargetZod.nullable(), atMost: TargetZod.nullable() })).max(20),
    seconds: z.strictObject({ quote: QuoteZod, value: SecondsZod }).nullish(),
    measured: z.strictObject({ quote: QuoteZod, ...measuredShape }).nullish(),
    /** What no check can measure. `replaces` is the place of an earlier entry in the plan; a text of null drops it. */
    unsupported: z
        .array(z.strictObject({ quote: QuoteZod, text: UnsupportedZod.nullable(), replaces: z.int().nonnegative().nullish() }))
        .max(12)
        .optional(),
});
export type CheckChanges = z.infer<typeof CheckChangesZod>;

/** The words of the user that led from the first checks to these, oldest first. */
const SaidZod = z.array(QuoteZod).min(1).max(40);

/** Frozen checks that took the place of earlier ones, because the user changed a target: a new plan, or the objectives of a driving test. */
export const CheckSetZod = z.union([
    z.strictObject({ said: SaidZod, tests: TestPlanZod }),
    z.strictObject({ said: SaidZod, objectives: AnyObjectivesZod, steps: z.int().positive().optional() }),
]);
export type CheckSet = z.infer<typeof CheckSetZod>;

/** Which set of frozen checks an experiment is judged by. The first one has no entry. */
export const CheckSetInfoZod = z.object({ number: z.int().min(2), said: SaidZod });
export type CheckSetInfo = z.infer<typeof CheckSetInfoZod>;
