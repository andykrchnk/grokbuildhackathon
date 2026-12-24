import { isDeepStrictEqual } from 'node:util';

import { CheckChangesZod, CheckSetZod, DesignFormatError, TestPlanZod, testUnits, type CheckSet, type Experiment, type Objective, type TestPlan } from '@repo/types';

// A later message of the user can change what a design is judged by. A planner, which never designs, reads the message and
// proposes the changes. This is where the host decides: only what quotes the user counts, and only what it names changes.

type Metric = keyof typeof testUnits;

type Bounds = { atLeast: number | null; atMost: number | null };

/** What a message changed. Without a set the checks stay as they are and only `unsupported` is worth saying. */
export interface ChangedChecks {
    set?: CheckSet;
    /** The changed targets in a few words, or nothing when only something unmeasurable changed. */
    summary: string;
    /** Wishes of this message that no check of a driving test can measure. A test plan holds its own. */
    unsupported: string[];
}

const NO_PLAN: TestPlan = { seconds: 10, part: 'output', axis: 'z', driver: null, checks: [], unsupported: [] };

/** How many quotes a set keeps. The newest say what counts now. */
const MAX_SAID = 40;

/** What a driving test measures besides the metrics it already has targets for. */
const DRIVEN: readonly Metric[] = ['forwardDistance', 'lateralDrift', 'maximumTilt'];

// Checks that read the measured axis or the driver, so another one would change what they mean.
const ABOUT_MOTION: readonly Metric[] = ['travel', 'displacement', 'sweep', 'cycles', 'returnError', 'turns', 'reverseTravel'];

/** How many wishes that nothing measures a plan keeps. Long chats collect them, and the newest say what counts now. */
const MAX_UNSUPPORTED = 40;

/** The same words, whatever their line breaks, capitals and typographic signs. */
const plain = (text: string) =>
    text
        .normalize('NFKC')
        .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
        .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

const LETTER = /^\p{L}$/u;

const DIGIT = /^\p{N}$/u;

/** Scripts that put spaces between words. In the others a quote can start and end anywhere. */
const SPACED = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]$/u;

/** Whether the message says the quote in whole words and numbers, and not only a piece such as "a" that any message holds. */
function isSaid(message: string, quote: string) {

    if (!quote || quote === message) return Boolean(quote);

    const letters = [...quote].filter((char) => LETTER.test(char));

    // A number, a word like "drop", or a word of a script that needs fewer signs for one.
    if (!/\p{N}/u.test(quote) && letters.length < 4 && letters.every((char) => SPACED.test(char))) return false;

    const isCut = (left = '', right = '') => (SPACED.test(left) && SPACED.test(right)) || (DIGIT.test(left) && DIGIT.test(right));

    for (let at = message.indexOf(quote); at >= 0; at = message.indexOf(quote, at + 1))
        if (!isCut(message[at - 1], quote[0]) && !isCut(quote.at(-1), message[at + quote.length])) return true;

    return false;
}

const show = (value: number) => String(Number(value.toFixed(3)));

export function boundsOf(checks: readonly Pick<Objective, 'metric' | 'operator' | 'target'>[], metric: string): Bounds {

    // With two bounds on the same side only the tighter one has an effect.
    const side = (operator: Objective['operator'], tighter: (...values: number[]) => number) => {

        const targets = checks.filter((check) => check.metric === metric && check.operator === operator).map((check) => check.target);

        return targets.length ? tighter(...targets) : null;
    };

    return { atLeast: side('atLeast', Math.max), atMost: side('atMost', Math.min) };
}

function describe({ atLeast, atMost }: Bounds) {

    if (atLeast !== null && atMost !== null) return atLeast === atMost ? show(atLeast) : show(atLeast) + ' to ' + show(atMost);

    if (atLeast !== null) return '≥ ' + show(atLeast);

    return atMost === null ? '' : '≤ ' + show(atMost);
}

function describeChange(metric: Metric, before: Bounds, after: Bounds) {

    const name = metric.replace(/[A-Z]/g, (letter) => ' ' + letter.toLowerCase());

    const [from, to] = [describe(before), describe(after)];

    if (from === to) return '';

    if (!to) return name + ' ' + from + ' ' + testUnits[metric] + ' no longer checked';

    return name + ' ' + (from && from + ' → ') + to + ' ' + testUnits[metric];
}

/** Where the surface a vehicle drives on ends, in metres from its start. */
function endOfRoad({ environment }: Experiment) {

    const road = environment.objects.find(({ id }) => id === 'platform') ?? environment.objects.find(({ id }) => id === 'ground');

    return road?.shape.type === 'box' ? road.transform.position.x + road.shape.size.x / 2 : Infinity;
}

/**
 * Merges what the planner read in a message into the frozen checks. Undefined when the message changes nothing.
 * Throws a DesignFormatError for a proposal that cannot count, above all for one that does not quote the message.
 */
export function changeChecks(experiment: Experiment, message: string, proposal: unknown): ChangedChecks | undefined {

    const parsed = CheckChangesZod.safeParse(proposal);

    if (!parsed.success) throw new DesignFormatError('Expected the changes in the given shape.');

    const { changes: named, seconds, measured, unsupported = [] } = parsed.data;

    const quotes = [...named, seconds, measured, ...unsupported].flatMap((item) => (item ? [item.quote] : []));

    const written = plain(message);

    for (const quote of quotes)
        if (!isSaid(written, plain(quote)))
            throw new DesignFormatError('The message does not say "' + quote + '" in whole words. Quote enough of it to show what the user asks for.');

    if (new Set(named.map(({ metric }) => metric)).size !== named.length) throw new DesignFormatError('Name each metric once.');

    for (const { metric, atLeast, atMost } of named)
        if (atLeast !== null && atMost !== null && atLeast > atMost) throw new DesignFormatError('No ' + metric + ' can meet both bounds.');

    const checks = experiment.tests?.checks ?? experiment.objectives;

    // "Keep it 120 mm tall" repeats a target. That must not make a new set, which no saved version was judged by.
    const changes = named.filter(({ metric, atLeast, atMost }) => !isDeepStrictEqual(boundsOf(checks, metric), { atLeast, atMost }));

    const metrics = changes.map(({ metric }) => metric);

    const said = [...(experiment.checkSet?.said ?? []), ...new Set(quotes)].slice(-MAX_SAID);

    if (!experiment.tests && (experiment.task.simulation || experiment.objectives.length)) {

        if (measured) throw new DesignFormatError('A driving test always measures its chassis.');

        return changeDrive(experiment, { changes, seconds: seconds?.value, unsupported: unsupported.flatMap(({ text }) => text ?? []), said });
    }

    const plan = experiment.tests ?? NO_PLAN;

    const kept = plan.checks.filter(({ metric }) => !metrics.includes(metric));

    // The part of an empty plan was only a guess.
    if (!measured && !plan.checks.length && changes.some(({ atLeast, atMost }) => atLeast !== null || atMost !== null))
        throw new DesignFormatError('Give the measured part for the first checks.');

    if (measured) {

        const { part, axis, driver } = measured;

        const bound = kept.filter(
            ({ metric }) => (part !== plan.part && metric !== 'partCount') || ((axis !== plan.axis || driver !== plan.driver) && ABOUT_MOTION.includes(metric)),
        );

        if (bound.length) throw new DesignFormatError('Keep measuring ' + plan.part + ': the message does not change ' + bound[0].metric + ', which is checked on it.');
    }

    for (const { replaces } of unsupported)
        if (replaces != null && replaces >= plan.unsupported.length) throw new DesignFormatError('No unmeasured requirement has the number ' + replaces + '.');

    const next = TestPlanZod.safeParse({
        seconds: seconds?.value ?? plan.seconds,
        part: measured?.part ?? plan.part,
        axis: measured?.axis ?? plan.axis,
        driver: measured ? measured.driver : plan.driver,
        checks: merge(plan.checks, changes, (metric, operator, target) => ({ metric, operator, target })),
        unsupported: [
            ...plan.unsupported.flatMap((text, index) => {

                const replacing = unsupported.filter(({ replaces }) => replaces === index);

                return replacing.length ? replacing.flatMap((change) => change.text ?? []) : text;
            }),
            ...unsupported.flatMap(({ text, replaces }) => (replaces == null ? (text ?? []) : [])),
        ]
            .filter((text, index, all) => all.indexOf(text) === index)
            .slice(-MAX_UNSUPPORTED),
    });

    if (!next.success) throw new DesignFormatError(next.error.issues[0]?.message ?? 'The changed checks do not fit together.');

    if (isDeepStrictEqual(next.data, plan)) return undefined;

    const { part, axis, driver } = next.data;

    const summary = [
        ...changes.map(({ metric, atLeast, atMost }) => describeChange(metric, boundsOf(plan.checks, metric), { atLeast, atMost })),
        // Without a check before, nothing was measured on another part or for another time.
        ...(plan.checks.length
            ? [
                  next.data.seconds === plan.seconds ? '' : describeTime(plan.seconds, next.data.seconds),
                  part === plan.part ? '' : 'measured part ' + plan.part + ' → ' + part,
                  axis === plan.axis ? '' : 'measured axis ' + plan.axis + ' → ' + axis,
                  driver === plan.driver ? '' : 'driven part ' + (plan.driver ?? 'none') + ' → ' + (driver ?? 'none'),
              ]
            : []),
    ];

    return { set: CheckSetZod.parse({ said, tests: next.data }), summary: summary.filter(Boolean).join(', '), unsupported: [] };
}

const describeTime = (from: number, to: number) => 'test time ' + show(from) + ' → ' + show(to) + ' s';

type Change = Bounds & { metric: Metric };

/** The checks with the new bounds of each changed metric in the place of its old ones. New metrics come last. */
function merge<T extends { metric: string }>(checks: readonly T[], changes: readonly Change[], create: (metric: Metric, operator: Objective['operator'], target: number) => T) {

    const build = ({ metric, atLeast, atMost }: Change) => [
        ...(atLeast === null ? [] : [create(metric, 'atLeast', atLeast)]),
        ...(atMost === null ? [] : [create(metric, 'atMost', atMost)]),
    ];

    const placed = checks.flatMap((check, index) => {

        const change = changes.find(({ metric }) => metric === check.metric);

        if (!change) return check;

        return checks.findIndex(({ metric }) => metric === check.metric) === index ? build(change) : [];
    });

    return [...placed, ...changes.filter(({ metric }) => !checks.some((check) => check.metric === metric)).flatMap(build)];
}

interface DriveChanges {
    changes: readonly Change[];
    seconds?: number;
    unsupported: string[];
    said: string[];
}

/** A driving test has objectives of its own and a world that was built for it, so only its targets and its time can change. */
function changeDrive(experiment: Experiment, { changes, seconds, unsupported, said }: DriveChanges): ChangedChecks | undefined {

    const { objectives, task } = experiment;

    const known = new Set<string>([...DRIVEN, ...objectives.map(({ metric }) => metric)]);

    const foreign = changes.find(({ metric }) => !known.has(metric));

    if (foreign) throw new DesignFormatError('A driving test cannot measure ' + foreign.metric + '. Name it in unsupported.');

    const end = endOfRoad(experiment);

    // The finish needs some room behind it.
    const tooFar = changes.find(({ metric, atLeast }) => metric === 'forwardDistance' && atLeast !== null && atLeast + 1 > end);

    const possible = changes.filter((change) => change !== tooFar);

    const beyond = tooFar
        ? [
              'Forward distance ' +
                  show(tooFar.atLeast!) +
                  ' m' +
                  (seconds === undefined ? '' : ' in ' + show(seconds) + ' s') +
                  ': the course ends after ' +
                  show(Math.floor(end)) +
                  ' m, so a longer one needs a new design',
          ]
        : [];

    const next = merge<Objective>(objectives, possible, (metric, operator, target) => {

        const same = objectives.find((objective) => objective.metric === metric && objective.operator === operator);

        return { id: same?.id ?? metric + (operator === 'atLeast' ? '-min' : '-max'), metric, operator, target, unit: testUnits[metric] };
    });

    // The time belongs to the distance. More of it for the shorter one that stays would only make the test easier.
    const steps = task.simulation && seconds !== undefined && !tooFar ? Math.round(seconds / task.simulation.timeStep) : task.simulation?.steps;

    const notes = [...unsupported, ...beyond];

    if (isDeepStrictEqual(next, [...objectives]) && steps === task.simulation?.steps) return notes.length ? { summary: '', unsupported: notes } : undefined;

    const summary = [
        ...possible.map(({ metric, atLeast, atMost }) => describeChange(metric, boundsOf(objectives, metric), { atLeast, atMost })),
        task.simulation && steps !== task.simulation.steps ? describeTime(task.simulation.steps * task.simulation.timeStep, steps! * task.simulation.timeStep) : '',
    ];

    return { set: CheckSetZod.parse({ said, objectives: next, steps }), summary: summary.filter(Boolean).join(', '), unsupported: notes };
}
