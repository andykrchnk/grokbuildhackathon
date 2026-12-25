import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { $$agent, AgentError, type AgentProvider, type AskInput } from '@repo/agent';
import {
    $$experiment,
    $$harness,
    $$stressTest,
    completeInstructions,
    enhanceContextInstructions,
    enhanceInstructions,
    nameInstructions,
    suggestInstructions,
    summarizeDesign,
    talkInstructions,
    type DesignSummary,
    type Workspace,
} from '@repo/harness';
import {
    DESIGN_NAME_MAX,
    gravityPresets,
    LEAD,
    NotImplementedError,
    showSafety,
    SuggestionZod,
    TalkReplyZod,
    type DesignPreview,
    type DesignRecord,
    type Environment,
    type EnvironmentObject,
    type Experiment,
    type Iteration,
    type Objective,
    type SpokenTurn,
    type StressReport,
    type Suggestion,
    type TalkInput,
    type TalkReply,
} from '@repo/types';

import { isFinished, spokenTurns } from './chat-run.ts';
import { frameOf, readStress } from './design-tools.ts';
import { $$designs, requireDb } from './designs.ts';
import { jsonIn } from './json-answer.ts';
import { locate } from './locate.ts';
import { $$messages, type MessageDocument } from './messages.ts';
import { providerFailure, requireProvider, toSource, type ProviderSource } from './provider-source.ts';
import { timeLimit } from './time-limit.ts';

import type { Db } from 'mongodb';
import type { ServerContext } from './router.ts';

// Writing help for the composer: next steps when the user is lost, inline completion and
// Enhance. All of it reads one description of the whole prototype, so nothing is guessed
// from the last message alone, and all of it is optional: a failure returns nothing.

type Host = Pick<ServerContext, 'store' | 'snapshots' | 'db' | 'sessions' | 'user' | 'workspace' | 'places'>;

// Two people who type or talk about the same design must not cut each other off. An account has one place for
// all its designs, so there the newest request replaces the one before it, whatever that was about.
const ownKey = (ctx: Host, designId: string) => (ctx.workspace === 'team' ? designId + '|' + (ctx.user ?? '') : ctx.workspace);

/** A request that a newer one of the same person replaces. */
interface Replaceable {
    controller: AbortController;
    /** Gives its place back. */
    leave: () => void;
}

/** Longest prototype description sent to the model. */
export const PROTOTYPE_MAX = 9000;

// A person asks a few times a minute; a page stuck in a loop would ask, and pay, all night.
const TALKS_PER_MINUTE = 20;

const TIMEOUTS = { suggest: 20_000, complete: 6_000, enhance: 60_000, name: 15_000, talk: 20_000 };

const suggestionSchema = {
    type: 'object',
    properties: {
        suggestions: {
            type: 'array',
            items: {
                type: 'object',
                properties: { kind: { type: 'string', enum: SuggestionZod.shape.kind.options }, title: { type: 'string' }, prompt: { type: 'string' } },
                required: ['kind', 'title', 'prompt'],
                additionalProperties: false,
            },
        },
    },
    required: ['suggestions'],
    additionalProperties: false,
};

const completionSchema = { type: 'object', properties: { word: { type: 'string' }, rest: { type: 'string' } }, required: ['word', 'rest'], additionalProperties: false };

const CompletionZod = z.object({ word: z.string().max(400), rest: z.string().max(1000) });

const nameSchema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false };

const talkSchema = {
    type: 'object',
    properties: {
        say: { type: 'string' },
        action: { type: 'string', enum: TalkReplyZod.shape.action.options },
        request: { type: 'string' },
        mentions: {
            type: 'array',
            items: {
                type: 'object',
                properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['part', 'agent'] }, name: { type: 'string' } },
                required: ['text', 'kind', 'name'],
                additionalProperties: false,
            },
        },
    },
    required: ['say', 'action', 'request', 'mentions'],
    additionalProperties: false,
};

const line = (text: string) => text.replace(/\s+/g, ' ').trim();

function clip(text: string, max: number) {

    const single = line(text);

    return single.length > max ? single.slice(0, max - 1).trimEnd() + '…' : single;
}

const number = (value: number) => String(Number(value.toPrecision(3)) + 0);

const list = (values: number[]) => values.map(number).join(' × ');

/** One part of the description, from its full text down to the shortest that still helps. */
interface Section {
    name: 'brief' | 'model' | 'parts' | 'joints' | 'environment' | 'tests' | 'stress' | 'problems' | 'run' | 'conversation';
    levels: string[];
}

// Sections that shrink one level at a time while the description is too long, least important first.
const SHRINK: Section['name'][] = ['parts', 'conversation', 'joints', 'parts', 'conversation', 'stress', 'tests', 'brief'];

function fit(sections: Section[]) {

    const level: Partial<Record<Section['name'], number>> = {};

    const render = () =>
        sections
            .map(({ name, levels }) => levels[Math.min(level[name] ?? 0, levels.length - 1)])
            .filter(Boolean)
            .join('\n\n');

    let text = render();

    for (const name of SHRINK) {

        if (text.length <= PROTOTYPE_MAX) break;
        level[name] = (level[name] ?? 0) + 1;
        text = render();
    }

    // Clipping can split an emoji, and half of one is not valid text for the API.
    return text.slice(0, PROTOTYPE_MAX).toWellFormed();
}

function describeParts({ parts }: DesignSummary): string[] {

    const label = (part: DesignSummary['parts'][number]) => clip(part.name, 60) + (part.id.toLowerCase() === part.name.toLowerCase() ? '' : ` [${clip(part.id, 40)}]`);

    const motion = (part: DesignSummary['parts'][number]) => (part.motion === 'fixed' ? 'fixed in place' : 'moves');

    const basics = (part: DesignSummary['parts'][number]) => `- ${label(part)}: ${list(part.sizeMm)} mm, ${clip(part.material, 30)}, ${number(part.massG)} g`;

    // Many parts are modelled in place with a zero position, so the box around the part says where it is.
    const centre = ({ boundsMm: { min, max } }: DesignSummary['parts'][number]) => min.map((low, axis) => number((low + max[axis]) / 2)).join(', ');

    const heading = `Parts (${parts.length}; size along x, y, z)`;

    // Even the shortest form names every part; very long lists share the room.
    const share = Math.min(60, Math.max(10, Math.floor(4000 / parts.length) - 2));

    return [
        heading + '\n' + parts.map((part) => `${basics(part)}, centre at ${centre(part)} mm, ${motion(part)}`).join('\n'),
        heading + '\n' + parts.map((part) => `${basics(part)}, ${motion(part)}`).join('\n'),
        `Parts (${parts.length}): ` + parts.map((part) => clip(part.name, share)).join(', '),
    ];
}

const jointNames: Record<string, string> = { fixed: 'fixed', revolute: 'hinge', prismatic: 'slider' };

function describeJoints({ joints }: DesignSummary): string[] {

    if (!joints.length) return ['Joints: none'];

    const lines = joints.map((joint) => {

        const axis = joint.axis && `, axis ${number(joint.axis.x)} ${number(joint.axis.y)} ${number(joint.axis.z)}`;

        const motor = joint.motor && `, motor ${number(joint.motor.targetVelocity)} rad/s up to ${number(joint.motor.maxTorque)} N·m`;

        const [a, b] = joint.parts;

        return { motor, text: `- ${jointNames[joint.type] ?? joint.type}: ${clip(a, 40)} to ${clip(b, 40)}${axis ?? ''}${motor ?? ''}` };
    });

    const motors = lines.filter((entry) => entry.motor);

    return [
        `Joints (${joints.length})\n` + lines.map((entry) => entry.text).join('\n'),
        `Joints: ${joints.length}, ${motors.length} with a motor` +
            motors
                .slice(0, 5)
                .map((entry) => '\n' + entry.text)
                .join(''),
    ];
}

function describeObject({ shape, transform: { position, rotation } }: EnvironmentObject) {

    switch (shape.type) {
        case 'box': {

            // Angle between the box's own up axis and the world's.
            const tilt = (Math.acos(Math.min(1, Math.max(-1, 1 - 2 * (rotation.x ** 2 + rotation.z ** 2)))) * 180) / Math.PI;

            const { x, y, z: depth } = shape.size;

            return { text: `box ${list([x, y, depth])} m` + (tilt > 0.5 ? ` tilted ${number(tilt)}°` : ''), top: position.y + y / 2 };
        }

        case 'sphere':
            return { text: `sphere of radius ${number(shape.radius)} m`, top: position.y + shape.radius };
        case 'convexHull':
            return { text: 'hump', top: position.y + shape.points.reduce((top, point) => Math.max(top, point.y), -Infinity) };
        case 'mesh':
            return { text: 'custom shape', top: position.y };
    }
}

function describeEnvironment({ gravity, objects }: Environment) {

    const strength = Math.hypot(gravity.x, gravity.y, gravity.z);

    const preset = Object.entries(gravityPresets).find(([, value]) => Math.abs(value - strength) < 0.02)?.[0];

    // One feature, such as stairs, is built from several objects with a common prefix.
    const features = new Map<string, EnvironmentObject[]>();

    for (const object of objects) {

        const key = /^(?:ground|ramp|stairs|bumps|wall|obstacle)-\d+/.exec(object.id)?.[0] ?? clip(object.id, 40);

        features.set(key, [...(features.get(key) ?? []), object]);
    }

    const lines = [...features].slice(0, 8).map(([key, members]) => {

        const shapes = members.map(describeObject);

        return `- ${key}: ${shapes[0].text}, top at ${number(Math.max(...shapes.map((shape) => shape.top)))} m` + (members.length > 1 ? `, ${members.length} pieces` : '');
    });

    return [`Test environment: gravity ${number(strength)} m/s²${preset ? ` (${preset})` : ''}`, ...(lines.length ? lines : ['- no ground or obstacles'])].join('\n');
}

function describeTests({ experiment, iterations, preview }: { experiment: Experiment; iterations: Iteration[]; preview?: DesignPreview }): string[] {

    const { tests, task } = experiment;

    // Results of another attempt are still a clue, but must not pass for the shown model.
    const shown = iterations.find((iteration) => iteration.id === preview?.iterationId);

    const measured = shown ?? iterations.at(-1);

    // The user may have changed the targets since it was measured.
    const objectives = measured?.objectives ?? experiment.objectives;

    const isOutdated = !isDeepStrictEqual(objectives, experiment.objectives);

    if (!objectives.length && !isOutdated && !tests?.unsupported.length) return [];

    const evaluation = measured?.evaluation;

    const failures = new Map(evaluation && !evaluation.passed ? evaluation.failures.map((failure) => [failure.objectiveId, failure.reason]) : []);

    const describeTarget = ({ metric, operator, target, unit }: Objective) =>
        `${clip(metric, 40)} ${operator === 'atLeast' ? 'at least' : 'at most'} ${number(target)} ${clip(unit, 12)}`;

    const lines = objectives.map((objective) => {

        const value = evaluation?.metrics.find((metric) => metric.metric === objective.metric);

        const target = '- ' + describeTarget(objective);

        const failure = failures.get(objective.id);

        if (!evaluation) return { failed: false, text: target };

        return {
            failed: failure !== undefined,
            text: target + (value ? `, measured ${number(value.value)}` : '') + (failure === undefined ? ', passed' : ', FAILED: ' + clip(failure, 120)),
        };
    });

    const source = !measured
        ? 'not measured yet'
        : shown
          ? `measured on the shown model, attempt ${iterations.indexOf(shown) + 1} of ${iterations.length}`
          : 'measured on an earlier attempt, not on the shown model';

    const part = tests?.part ?? task.simulation?.trackPartId;

    const heading = `Tests (${source}${part ? ', on ' + clip(part, 40) : ''})`;

    const failed = lines.filter((entry) => entry.failed);

    const show = (title: string, texts: string[] = []) => (texts.length ? '\n' + title + ': ' + texts.map((text) => clip(text, 100)).join('; ') : '');

    // The planner marks what only the stress test of a part can answer.
    const isStrength = (text: string) => /^stress test:/i.test(text);

    const unsupported =
        (isOutdated
            ? show('The user changed the targets since. Not measured yet', experiment.objectives.length ? experiment.objectives.map(describeTarget) : ['no targets any more'])
            : '') +
        show(
            'Not simulated, needs a stress test of the part',
            tests?.unsupported.filter(isStrength).map((text) => text.replace(/^stress test:\s*/i, '')),
        ) +
        show(
            'Cannot be measured here',
            tests?.unsupported.filter((text) => !isStrength(text)),
        );

    return [
        [heading, ...lines.map((entry) => entry.text)].join('\n') + unsupported,
        [`${heading}: ${lines.length} checks, ${failed.length} failed${isOutdated ? ', targets changed since' : ''}`, ...failed.slice(0, 6).map((entry) => entry.text)].join('\n'),
    ];
}

const MAX_STRESS_TESTS = 8;

/** The newest stress tests of single parts. */
function describeStress(reports: StressReport[], { parts }: DesignPreview): string[] {

    const tests = reports.map((report) => {

        const { name, partId, requiredSafety, maxDeflectionMm, stale, figures } = report;

        const { verdict, outcome } = readStress(report);

        const part = parts.find(({ id }) => id === partId);

        const weakest = part ? frameOf(part).speak(figures.peakOn) : figures.peakOn;

        const text =
            `- ${clip(part?.name ?? partId, 40)}, ${clip(name, 60)}: ${showSafety(verdict.safety)}× safety, ${number(requiredSafety)}× needed` +
            (verdict.rules.some(({ id, passed }) => id === 'buckling' && !passed) ? `, buckles at ${showSafety(verdict.buckling!)}×` : '') +
            `, bends ${number(figures.deflectionMm)} mm` +
            (maxDeflectionMm ? ` of ${number(maxDeflectionMm)} mm allowed` : '') +
            `, weakest at ${clip(weakest, 80)}: ${outcome}` +
            (stale ? '. OUTDATED, the part or the calculation has changed since' : '');

        return { failed: !verdict.passed && !stale, text };
    });

    const heading = 'Stress tests (estimates for single parts under a steady load';

    const failed = tests.filter((test) => test.failed);

    return [
        [heading + ', newest last)', ...tests.slice(-MAX_STRESS_TESTS).map(({ text }) => text)].join('\n'),
        [`${heading}): ${tests.length}, ${failed.length} failed`, ...failed.slice(-3).map(({ text }) => text)].join('\n'),
    ];
}

/** Problems the CAD inspection finds in the shown model, as the harness would report them. */
function inspectionProblems(preview: DesignPreview) {

    // Older previews carry no joints, so their connections cannot be judged.
    if (!preview.joints) return [];

    try {

        return $$harness.inspectDraft({
            assembly: preview.assembly,
            joints: preview.joints,
            parts: preview.parts.map((part) => ({ ...part, colliders: [{ type: 'mesh', mesh: part.mesh }] })),
        }).warnings;
    } catch {

        return [];
    }
}

/** What the experiment files say; anything missing is left out. */
async function readModel(target: Workspace): Promise<Section[]> {

    const [experiment, iterations, preview] = await Promise.all([
        $$experiment.get(target).catch(() => undefined),
        $$experiment.getIterations(target).catch((): Iteration[] => []),
        $$experiment.preview(target).catch(() => undefined),
    ]);

    const stress = preview ? await $$stressTest.list(target, { model: preview }).catch((): StressReport[] => []) : [];

    const summary = preview && summarizeDesign(preview);

    const problems = preview ? inspectionProblems(preview) : [];

    return [
        {
            name: 'model',
            levels: [
                summary
                    ? `Current model: ${clip(summary.name, 100)}, ${list(summary.sizeMm)} mm overall (x × y × z, y is up), ${number(summary.massG)} g, ${summary.parts.length} parts`
                    : 'Current model: none yet',
            ],
        },
        ...(summary
            ? [
                  { name: 'parts' as const, levels: describeParts(summary) },
                  { name: 'joints' as const, levels: describeJoints(summary) },
              ]
            : []),
        ...(problems.length
            ? [
                  {
                      name: 'problems' as const,
                      levels: [
                          'Problems found by the inspection\n' +
                              problems
                                  .slice(0, 5)
                                  .map((problem) => '- ' + clip(problem, 160))
                                  .join('\n'),
                      ],
                  },
              ]
            : []),
        ...(experiment
            ? [
                  { name: 'tests' as const, levels: describeTests({ experiment, iterations, preview }) },
                  { name: 'environment' as const, levels: [describeEnvironment(experiment.environment)] },
              ]
            : []),
        ...(preview && stress.length ? [{ name: 'stress' as const, levels: describeStress(stress, preview) }] : []),
    ];
}

function describeRun(last: MessageDocument | undefined) {

    if (last?.role !== 'assistant') return '';

    if (!isFinished(last.status)) return 'Last run: still working on the latest request';

    if (last.status === 'failed') return 'Last run: FAILED' + (last.reason ? ', ' + clip(last.reason, 300) : '');

    return last.status === 'cancelled' ? 'Last run: stopped by the user' : '';
}

function describeConversation(messages: MessageDocument[]): string[] {

    const write = (recent: ReturnType<typeof spokenTurns>, request: number, reply: number) =>
        recent.length
            ? 'Conversation (oldest first)\n' +
              recent
                  .map(({ role, content }) =>
                      // The reply's own follow-up line is one idea from the last turn, not a fact.
                      role === 'user' ? 'User: ' + clip(content, request) : 'Assistant: ' + clip(content.replace(/^Next prompt:.*$/gm, ''), reply),
                  )
                  .join('\n')
            : '';

    const spoken = messages.flatMap(spokenTurns);

    return [write(spoken.slice(-10), 600, 500), write(spoken.slice(-10), 600, 160), write(spoken.slice(-4), 300, 120)];
}

const outcomes: Partial<Record<MessageDocument['status'], string>> = { complete: 'finished', failed: 'FAILED', cancelled: 'stopped by the user' };

/** A run for the spokesperson: who works on what, the newest steps and what came out. `ended` asks for the last one that is over. */
function describeTeam(messages: MessageDocument[], ended = false) {

    const latest = messages.findLast((message) => message.role === 'assistant');

    // A request that waited may have started before anyone heard about the run before it.
    const reply = ended ? (latestReply(messages) ?? latest) : latest;

    if (!reply) return 'No run yet.';

    const request = messages.findLast((message) => message.role === 'user' && message.seq < reply.seq);

    const seconds = Math.max(0, Math.round(((reply.finishedAt ?? new Date()).getTime() - reply.createdAt.getTime()) / 1000));

    const members = (reply.team ?? []).map(({ name, role, status, task, doing, waitingFor, parts }) =>
        [
            `- ${name} (${role}), ${status}`,
            task && 'task: ' + clip(task, 160),
            doing && 'now: ' + clip(doing, 160),
            waitingFor && 'waits for ' + waitingFor,
            parts.length && 'parts: ' + clip(parts.join(', '), 200),
        ]
            .filter(Boolean)
            .join('; '),
    );

    // The lead often makes a small change alone; the user still asks who built the wheels.
    const builders = members.length ? undefined : messages.findLast((message) => message.team?.length && message.seq < reply.seq)?.team;

    // Thoughts are the least telling lines and the most frequent ones.
    const steps = (reply.activity ?? []).filter((entry) => entry.kind !== 'thought').slice(-14);

    return [
        `Run: ${outcomes[reply.status] ?? 'WORKING NOW'}, ${seconds} s` + (reply.reason ? ', ' + clip(reply.reason, 300) : ''),
        request && 'Request: ' + clip(request.content, 500),
        members.length ? 'Agents\n' + members.join('\n') : 'One agent: ' + LEAD,
        builders &&
            'Agents of an earlier run, not working now\n' +
                builders.map(({ name, role, task, parts }) => `- ${name} (${role}); task: ${clip(task, 160)}; parts: ${clip(parts.join(', '), 200) || 'none'}`).join('\n'),
        steps.length &&
            'Newest steps, oldest first\n' +
                steps
                    .map(({ actor, to, text, detail, status }) =>
                        [
                            `- ${actor ?? LEAD}${to ? ' to ' + to : ''}: ${clip(text, 220)}`,
                            status === 'active' && 'still running',
                            status === 'error' && 'FAILED',
                            detail && clip(detail, 160),
                        ]
                            .filter(Boolean)
                            .join(', '),
                    )
                    .join('\n'),
        isFinished(reply.status) && reply.content.trim() && 'Written answer: ' + clip(reply.content, 1500),
        reply !== latest && 'After it, the next request has started already.',
    ]
        .filter(Boolean)
        .join('\n');
}

/** Puts untrusted text between tags it cannot close itself. */
function block(tag: 'prototype' | 'draft' | 'message' | 'team' | 'spoken', text: string) {

    return `<${tag}>${text.replace(/<(?=\s*\/?\s*(?:prototype|draft|message|team|spoken|event)\b)/gi, '‹').toWellFormed()}</${tag}>`;
}

/** A name from the prompt's own first words, for when the model cannot give one: the thing itself, without "please design a" and what it must do. */
export function nameFromPrompt(prompt: string) {

    const text = line(prompt.split(/[\n.!?]/).find((part) => part.trim()) ?? '');

    const subject = text.replace(
        /^(?:(?:please|can you|could you|i want|i need|i'd like|help me|let's)\s+)*(?:(?:to\s+)?(?:design|build|create|generate|make|model|simulate|draw|construct|develop)\s+)?(?:me\s+)?(?:(?:an?|the)\s+)?/iu,
        '',
    );

    const words = (subject.split(/[,;:]\s|\s+(?:that|which|with|using|capable of|to|so that|and then)\s+/iu)[0]?.trim() || text).split(' ');

    let name = '';

    for (const word of words) {

        if (name && name.length + word.length + 1 > 40) break;
        name += (name ? ' ' : '') + word;
    }

    name = name.replace(/[\s,;:–-]+$/u, '').slice(0, DESIGN_NAME_MAX);

    return name.charAt(0).toUpperCase() + name.slice(1);
}

function readTalk(answer: string, spoken: boolean): TalkReply {

    const RawZod = TalkReplyZod.extend({ say: z.string(), request: z.string(), mentions: z.array(z.unknown()) });

    const { say, action, request, mentions } = RawZod.parse(jsonIn(answer));

    const text = clip(say, 1200);

    const wanted = clip(request, 2000);

    if (spoken && !text) throw new AgentError('No spoken answer');

    return TalkReplyZod.parse({
        say: text,
        // Only the user's own words may start or stop work, and a request needs its text.
        action: !spoken || (action === 'send' && !wanted) ? 'answer' : action,
        ...(spoken && action === 'send' && wanted ? { request: wanted } : {}),
        mentions: mentions
            .flatMap((entry) => {

                const { success, data } = TalkReplyZod.shape.mentions.element.safeParse(entry);

                return success && text.includes(data.text) ? [data] : [];
            })
            .slice(0, 12),
    });
}

function readSuggestions(answer: string): Suggestion[] {

    const { suggestions } = z.object({ suggestions: z.array(z.unknown()) }).parse(jsonIn(answer));

    const titles = new Set<string>();

    // One bad entry must not cost the user the good ones.
    const valid = suggestions.flatMap((entry) => {

        const parsed = SuggestionZod.safeParse(entry);

        if (!parsed.success || titles.has(parsed.data.title.toLowerCase())) return [];
        titles.add(parsed.data.title.toLowerCase());

        return [parsed.data];
    });

    if (!valid.length) throw new AgentError('No usable suggestion');

    return valid.slice(0, 4);
}

// People often type without diacritics, and the model puts them back.
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const bare = (word: string) => fold(word).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** Drops the end of the draft when the continuation starts by saying it again. */
function withoutRepeat(written: string[], words: string[]) {

    for (let count = Math.min(written.length, words.length); count > 0; count--) {

        const tail = written.slice(-count).map(bare);

        // Repeated numbers and signs can be meant, as in "100 x 100 x 100".
        if (tail.some((word) => /\p{L}{3}/u.test(word)) && tail.every((word, index) => word === bare(words[index]))) return words.slice(count);
    }

    return words;
}

/**
 * Turns the model's answer into the text to insert at the caret. `word` is the draft's last
 * word, finished when it was cut off, so whether a space is needed never has to be guessed.
 */
export function continueDraft({ draft, word, rest }: { draft: string; word: string; rest: string }) {

    const typed = /[\p{L}\p{N}]\S*(?=[^\p{L}\p{N}]*$)/u.exec(draft)?.[0].normalize('NFC') ?? '';

    const given = line(word)
        .replace(/^[^\p{L}\p{N}]+/u, '')
        .normalize('NFC');

    // The caret still touches the last word.
    const open = typed !== '' && draft.normalize('NFC').endsWith(typed);

    let ending = '';

    let text = line(rest.replace(/```\w*/g, ' '));

    if (open && fold(given).startsWith(fold(typed))) ending = given.slice(typed.length);
    else if (!fold(typed).startsWith(bare(given))) {

        // A different word cannot be joined to what is already there.
        if (open) return '';
        text = given + ' ' + text;
    }

    if (/^["'„“”«»`‘’].*["'„“”«»`‘’]$/u.test(text)) text = text.replace(/^["'„“”«»`‘’]+|["'„“”«»`‘’]+$/gu, '').trim();

    const written = draft.trim().split(/\s+/);

    if (ending) written[written.length - 1] += ending;

    const words = withoutRepeat(written, text.split(' ').filter(Boolean));

    // Only the sentence being written; a full stop inside a number or before one does not end it.
    const tail = (/^.*?[.!?…](?=\s+\p{Lu}|$)/u.exec(words.join(' '))?.[0] ?? words.join(' ')).trim();

    // The prompt asks for 14 words. Far more than that is an answer, not a completion.
    if (tail.split(' ').length > 20) return '';

    if (!tail) return ending;

    const attached = /^[,.;:!?)\]]/.test(tail) || (!ending && /[\s([„]$/u.test(draft));

    return ending + (attached ? '' : ' ') + tail;
}

/** A request that already ends its sentence needs no completion. */
const isComplete = (draft: string) => /[.!?…]["'”“’)\]]*\s*$/u.test(draft);

// Keeps the most recently used entries only.
function createCache<T>(limit: number) {

    const entries = new Map<string, T>();

    return {
        get(key: string) {

            const value = entries.get(key);

            if (value !== undefined) {

                entries.delete(key);
                entries.set(key, value);
            }

            return value;
        },
        set(key: string, value: T) {

            entries.delete(key);
            entries.set(key, value);

            for (const oldest of entries.keys()) {

                if (entries.size <= limit) break;
                entries.delete(oldest);
            }
        },
    };
}

/** When each file the description reads last changed. Every write replaces its file, so this is a cheap version. */
function fileTimes({ root, experimentId }: Workspace) {

    return Promise.all(
        ['preview.json', 'environment.json', 'tests.json', 'iterations', 'stress.json', 'checks'].map((name) =>
            stat(join(root, experimentId, name)).then(
                ({ mtimeMs }) => mtimeMs,
                () => 0,
            ),
        ),
    );
}

// Other errors can quote the request, so only their kind reaches the log.
function report(task: string, error: unknown) {

    const status = typeof error === 'object' && error !== null && 'status' in error ? ' ' + String(error.status) : '';

    const kind = error instanceof AgentError ? error.message : error instanceof Error ? error.constructor.name + ' ' + error.name : 'unknown error';

    console.error('Could not ' + task + ': ' + kind + status);
}

const latestReply = (messages: MessageDocument[]) => messages.findLast((message) => message.role === 'assistant' && isFinished(message.status));

export function createAssistant(providers: AgentProvider | ProviderSource, timeouts = TIMEOUTS) {

    const providerOf = toSource(providers);

    const models = createCache<Promise<Section[]>>(50);

    const descriptions = createCache<string>(50);

    const completions = createCache<string>(200);

    const suggesting = new Map<string, Promise<Suggestion[]>>();

    const completing = new Map<string, Replaceable>();

    const talking = new Map<string, Replaceable>();

    const talked = new Map<string, number[]>();

    function replace(requests: Map<string, Replaceable>, key: string) {

        const older = requests.get(key);

        older?.controller.abort();
        older?.leave();
        requests.delete(key);
    }

    const ask = async (provider: AgentProvider, input: Omit<AskInput, 'model'>) => $$agent.ask($$agent.create(provider), { ...input, model: provider.quickModel });

    async function describe({ ctx, db, design, messages }: { ctx: Host; db: Db; design: DesignRecord; messages?: MessageDocument[] }) {

        const target = design.experimentId ? await locate(ctx, design.experimentId) : undefined;

        const files = target ? target.experimentId + ' ' + (await fileTimes(target)).join(' ') : '';

        // Every new message moves updatedAt, so typing costs one small query instead of the whole
        // conversation with its activity logs.
        const version = design.id + ' ' + design.updatedAt + ' ' + files;

        const known = descriptions.get(version);

        if (known) return known;

        const history = messages ?? (await $$messages.list({ db, designId: design.id }));

        let model = models.get(files);

        if (target && !model) {

            model = readModel(target);
            models.set(files, model);
        }

        const first = history.find((message) => message.role === 'user');

        const last = history.at(-1);

        const text = fit([
            { name: 'brief', levels: [600, 300].map((max) => `Design: ${clip(design.name, 80)}` + (first ? '\nOriginal request: ' + clip(first.content, max) : '')) },
            ...((await model) ?? [{ name: 'model', levels: ['Current model: none yet'] }]),
            { name: 'run', levels: [describeRun(last)] },
            { name: 'conversation', levels: describeConversation(history.filter((message) => message !== first)) },
        ]);

        // An open reply, or one a retry can still take over, changes without a new message.
        if (last?.sessionId && isFinished(last.status)) descriptions.set(version, text);

        return text;
    }

    /** One compact plain-text description of the whole prototype and how it got here. */
    async function describePrototype({ ctx, designId }: { ctx: Host; designId: string }) {

        const db = requireDb(ctx);

        return describe({ ctx, db, design: await $$designs.get({ db, designId }) });
    }

    /** The conversation once no reply is about to be written; `busy` while a run or a send is going on. */
    async function settled({ ctx, db, design }: { ctx: Host; db: Db; design: DesignRecord }) {

        for (let attempt = 1; ; attempt++) {

            const messages = await $$messages.list({ db, designId: design.id });

            const last = messages.findLast((message) => message.role === 'assistant');

            const active = Boolean(design.experimentId && ctx.sessions?.isActive(design.experimentId));

            const open = last !== undefined && !isFinished(last.status);

            // A run leaves the active list just before its reply is stored as finished.
            if (active || !open || attempt === 10) return { messages, busy: active || open };

            await delay(200);
        }
    }

    async function generate({
        ctx,
        db,
        design,
        messages,
        reply,
        provider,
    }: {
        ctx: Host;
        db: Db;
        design: DesignRecord;
        messages: MessageDocument[];
        reply: MessageDocument;
        provider: AgentProvider;
    }) {

        const answer = await ask(provider, {
            system: suggestInstructions,
            message: block('prototype', await describe({ ctx, db, design, messages })),
            effort: 'low',
            maxTokens: 4000,
            schema: suggestionSchema,
            signal: timeLimit(timeouts.suggest),
        });

        const suggestions = readSuggestions(answer);

        await $$messages.update({ db, id: reply.id, patch: { suggestions } });

        return suggestions;
    }

    /** Three or four directions for the design, stored with its latest finished reply. */
    async function suggest({ ctx, designId }: { ctx: Host; designId: string }): Promise<{ suggestions: Suggestion[] }> {

        const db = requireDb(ctx);

        let stored: Suggestion[] = [];

        try {

            const design = await $$designs.get({ db, designId });

            const { messages, busy } = await settled({ ctx, db, design });

            const reply = latestReply(messages);

            if (!reply) return { suggestions: [] };
            stored = reply.suggestions ?? [];

            const provider = busy ? undefined : await providerOf(ctx.user);

            if (!provider?.ask) return { suggestions: stored };

            if (stored.length) {

                // Storing suggestions moved updatedAt; a later material or environment change or stress test makes them old.
                const [preview = 0, environment = 0, , , stress = 0] = design.experimentId ? await fileTimes(await locate(ctx, design.experimentId)) : [];

                if (Math.max(preview, environment, stress) <= reply.updatedAt.getTime()) return { suggestions: stored };
            }

            let pending = suggesting.get(reply.id);

            if (!pending) {

                const leave = ctx.places.take(ctx.workspace, 'suggest');

                pending = generate({ ctx, db, design, messages, reply, provider }).finally(() => {

                    leave();
                    suggesting.delete(reply.id);
                });
                suggesting.set(reply.id, pending);
            }

            return { suggestions: await pending };
        } catch (error) {

            if (error instanceof TRPCError) throw error;
            report('suggest next steps', error);

            return { suggestions: stored };
        }
    }

    /** The text to append to the draft at the caret, or nothing. */
    async function complete({ ctx, designId, draft, signal }: { ctx: Host; designId: string; draft: string; signal?: AbortSignal }): Promise<{ completion: string }> {

        const db = requireDb(ctx);

        const key = ownKey(ctx, designId);

        // A newer request means the older draft is gone.
        replace(completing, key);

        const empty = !draft.trim();

        // Nobody asked for a completion, so nobody has to hear why there is none.
        if (!empty && (isComplete(draft) || !ctx.places.isFree(ctx.workspace, 'complete'))) return { completion: '' };

        const controller = new AbortController();

        const limit = timeLimit(timeouts.complete, controller.signal, signal);

        // An empty draft only looks at what is stored.
        const leave = empty ? () => undefined : ctx.places.take(ctx.workspace, 'complete');

        completing.set(key, { controller, leave });

        try {

            const design = await $$designs.get({ db, designId });

            if (empty) return { completion: latestReply(await $$messages.list({ db, designId }))?.suggestions?.[0]?.prompt ?? '' };

            const provider = await providerOf(ctx.user);

            if (!provider?.ask) return { completion: '' };

            const prototype = await describe({ ctx, db, design });

            limit.throwIfAborted();

            // An answer belongs to who asked and paid for it, even when somebody else types the very same.
            const question = [ctx.workspace, ctx.user, prototype, draft].join('\n');

            const known = completions.get(question);

            if (known !== undefined) return { completion: known };

            const answer = await ask(provider, {
                system: completeInstructions,
                message: block('prototype', prototype) + '\n' + block('draft', draft),
                effort: 'low',
                maxTokens: 1500,
                schema: completionSchema,
                signal: limit,
            });

            const completion = continueDraft({ draft, ...CompletionZod.parse(jsonIn(answer)) });

            completions.set(question, completion);

            return { completion };
        } catch (error) {

            if (error instanceof TRPCError) throw error;

            // Typing on is not a failure.
            if (!controller.signal.aborted && !signal?.aborted) report('complete a draft', error);

            return { completion: '' };
        } finally {

            leave();

            if (completing.get(key)?.controller === controller) completing.delete(key);
        }
    }

    /** Rewrites a draft into a clearer prompt; with a design, one that fits the whole prototype. */
    async function enhance({ ctx, text, designId }: { ctx: Host; text: string; designId?: string }) {

        const provider = await requireProvider(providerOf, ctx.user);

        if (!provider.ask) {

            if (!ctx.sessions) throw new NotImplementedError('Prompt enhancement');

            return ctx.sessions.enhance(text, ctx.user);
        }

        const limit = timeLimit(timeouts.enhance);

        try {

            const prototype = designId && (await describePrototype({ ctx, designId }));

            const answer = await ask(provider, {
                system: prototype ? enhanceInstructions + '\n\n' + enhanceContextInstructions : enhanceInstructions,
                message: (prototype ? block('prototype', prototype) + '\n' : '') + block('message', text),
                effort: 'low',
                maxTokens: 4000,
                signal: limit,
            });

            return answer.trim().slice(0, 4000) || text;
        } catch (error) {

            if (error instanceof TRPCError) throw error;

            if (limit.aborted) throw new TRPCError({ code: 'TIMEOUT', message: 'Enhancing took too long. Try again.' });
            report('enhance a prompt', error);
            throw providerFailure(error) ?? new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Could not enhance this prompt. Try again.' });
        }
    }

    /** What the team's spokesperson says next. The caller speaks it and carries out the action. */
    async function talk({
        ctx,
        input: { designId, said, event, language, turns },
        signal,
    }: {
        ctx: Host;
        input: Omit<TalkInput, 'turns'> & { turns: SpokenTurn[] };
        signal?: AbortSignal;
    }) {

        const provider = await requireProvider(providerOf, ctx.user);

        if (!provider.ask) throw new NotImplementedError('Voice conversation');

        const db = requireDb(ctx);

        const key = ownKey(ctx, designId);

        // Someone who speaks again has more to say than the last request knew.
        replace(talking, key);

        const minuteAgo = Date.now() - 60_000;

        for (const [id, times] of talked) if ((times.at(-1) ?? 0) < minuteAgo) talked.delete(id);

        const recent = (talked.get(key) ?? []).filter((time) => time > minuteAgo);

        if (recent.length >= TALKS_PER_MINUTE) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'That was a lot of questions. Try again in a minute.' });

        talked.set(key, [...recent, Date.now()]);

        const leave = ctx.places.take(ctx.workspace, 'talk');

        const controller = new AbortController();

        const timeout = timeLimit(timeouts.talk);

        const limit = AbortSignal.any([controller.signal, timeout, ...(signal ? [signal] : [])]);

        talking.set(key, { controller, leave });

        try {

            const design = await $$designs.get({ db, designId });

            // A report on a finished run must not be written before its reply is stored.
            const messages = event === 'finished' ? (await settled({ ctx, db, design })).messages : await $$messages.list({ db, designId });

            const prototype = await describe({ ctx, db, design, messages });

            limit.throwIfAborted();

            const answer = await ask(provider, {
                system: talkInstructions,
                message: [
                    block('prototype', prototype),
                    block('team', describeTeam(messages, event === 'finished')),
                    turns.length && block('spoken', turns.map(({ from, text }) => `${from === 'user' ? 'User' : 'You'}: ${clip(text, 600)}`).join('\n')),
                    'Language: ' + language,
                    said ? block('message', said) : `<event>${event}</event>`,
                ]
                    .filter(Boolean)
                    .join('\n'),
                effort: 'low',
                maxTokens: 2000,
                schema: talkSchema,
                signal: limit,
            });

            return readTalk(answer, said !== undefined);
        } catch (error) {

            if (error instanceof TRPCError) throw error;

            if (controller.signal.aborted || signal?.aborted) throw new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: 'Interrupted' });

            report('answer aloud', error);

            if (timeout.aborted) throw new TRPCError({ code: 'TIMEOUT', message: 'The answer took too long. Try again.' });

            throw providerFailure(error) ?? new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Could not answer. Try again.' });
        } finally {

            leave();

            if (talking.get(key)?.controller === controller) talking.delete(key);
        }
    }

    /** Names a project that was created without a name, from its first prompt. Never throws: the run does not wait for it. */
    async function name({ ctx, designId, prompt }: { ctx: Host; designId: string; prompt: string }) {

        let chosen: string | undefined;

        try {

            const provider = await providerOf(ctx.user);

            if (provider?.ask) {

                const answer = await ask(provider, {
                    system: nameInstructions,
                    message: block('message', clip(prompt, 2000)),
                    effort: 'low',
                    maxTokens: 1000,
                    schema: nameSchema,
                    signal: timeLimit(timeouts.name),
                });

                // An empty name means the prompt says nothing about what to build; the next one may.
                chosen = line(z.object({ name: z.string().max(400) }).parse(jsonIn(answer)).name).replace(/^["'„“”«»]+|["'“”«».]+$/gu, '');
            }
        } catch (error) {

            report('name a project', error);
        }

        chosen ??= nameFromPrompt(prompt);

        if (chosen) await $$designs.nameUnnamed({ db: requireDb(ctx), designId, name: chosen }).catch((error: unknown) => report('name a project', error));
    }

    return { describePrototype, suggest, complete, enhance, talk, name };
}
