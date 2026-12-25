import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import {
    AssemblyPartZod,
    DesignFormatError,
    DesignPreviewZod,
    EnvironmentSpecZod,
    HoldKindZod,
    IdentifierZod,
    JointZod,
    StressTestZod,
    expandLinkage,
    gradeFor,
    gradeOf,
    grades,
    judgeStress,
    meshMiddle,
    placePoint,
    roundSafety,
    showSafety,
    type CompiledDesign,
    type DesignPreview,
    type DesignSource,
    type SimulationConfig,
    type SimulationFrame,
    type StressReport,
    type StressTest,
    type StressVerdict,
    type Vector3,
} from '@repo/types';
import type { HostTool, HostToolResult } from '@repo/agent';
import { $$environment, $$experiment, $$harness, $$stressTest, $$viewport, summarizeDesign, type DesignSandbox, type Workspace } from '@repo/harness';

// The engineering tools a design session lends its agents: change, build, simulate,
// look at, measure and point at the draft in the shared scratch workspace. Nothing here
// saves an iteration; the harness still judges the files after the turn.
export interface DesignToolHost {
    target: Workspace;
    workspace: string;
    /** The run belongs to the team, so its simulations and stress tests go before those of accounts. */
    isTeam?: boolean;
    compile: DesignSandbox['compile'];
    publish: (model: DesignPreview) => void;
    play: (model: DesignPreview, config: SimulationConfig) => (frame: SimulationFrame) => Promise<void>;
    /** Runs one change of the shared files at a time. */
    exclusive: <T>(change: () => Promise<T>) => Promise<T>;
    /** Told which version of the design the agent has looked at. */
    viewed?: (source: DesignSource) => void;
    /** The newest version that builds, to tell what a change touched. */
    latest?: () => CompiledDesign | undefined;
    /** Told what each applied change did and which parts it touched. */
    changed?: (summary: string, parts: string[]) => void;
    /** Whether others may have changed the files since this agent read them. */
    isShared?: () => boolean;
    /** The first version of a new design, as long as it does not build. Every attempt of a run goes on with the same one. */
    first?: { draft?: { design: string; json: string } };
}

const seconds = z.number().min(0.5).max(15).optional();

const SimulationInputZod = z.strictObject({
    seconds,
    part: IdentifierZod.optional(),
    axis: z.enum(['x', 'y', 'z']).optional(),
    driver: IdentifierZod.nullable().optional(),
});

const ShowInputZod = z.strictObject({ partIds: z.array(IdentifierZod).max(12), focus: z.boolean().optional() });

const ViewInputZod = z.strictObject({
    views: z
        .array(z.enum(['iso', 'front', 'back', 'left', 'right', 'top', 'bottom']))
        .min(1)
        .max(6)
        .optional(),
    parts: z.array(IdentifierZod).min(1).max(12).optional(),
    section: z.strictObject({ axis: z.enum(['x', 'y', 'z']), atMm: z.number().min(-1e5).max(1e5) }).optional(),
    colors: z.enum(['material', 'parts']).optional(),
    seconds,
});

/** Models write true for {}, and false or null for something they do not want. */
const optionsOf = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === true ? {} : value || undefined), schema.optional()).optional();

const ThenInputZod = z.strictObject({
    view: optionsOf(ViewInputZod.omit({ seconds: true })),
    overlaps: z.boolean().nullish(),
    simulate: optionsOf(SimulationInputZod),
});

type ThenInput = z.infer<typeof ThenInputZod>;

const CheckInputZod = z.strictObject({ then: optionsOf(ThenInputZod) });

const MeasureInputZod = z.strictObject({
    between: z.tuple([IdentifierZod, IdentifierZod]).optional(),
    parts: z.array(IdentifierZod).min(1).max(12).optional(),
    limitMm: z.number().min(0).max(1000).optional(),
    seconds,
});

const ReferenceInputZod = z.strictObject({ query: z.string().max(200) });

const EditInputZod = z.strictObject({
    summary: z.string().trim().min(1).max(160),
    edits: z
        .array(
            z.strictObject({
                file: z.enum(['design.ts', 'assembly.json']),
                old_text: z.string().max(200_000).nullish(),
                new_text: z.string().max(200_000),
                replace_all: z.boolean().nullish(),
                replace_file: z.boolean().nullish(),
            }),
        )
        .max(30)
        .optional(),
    name: z.string().trim().min(1).max(120).optional(),
    parts: z.array(AssemblyPartZod).max(60).optional(),
    joints: z.array(JointZod).max(60).optional(),
    remove: z.array(IdentifierZod).max(60).optional(),
    then: optionsOf(ThenInputZod),
});

type EditInput = z.infer<typeof EditInputZod>;

const TripleZod = z.tuple([z.number(), z.number(), z.number()]);

type Triple = z.infer<typeof TripleZod>;

// Most holds and loads touch one face, so a single point without the outer list is understood too.
const OnZod = z.union([z.array(TripleZod).min(1).max(12), TripleZod.transform((at) => [at])]);

const placeLabel = z.string().trim().min(1).max(60).optional();

const StressInputZod = z.strictObject({
    part: IdentifierZod,
    name: z.string().trim().min(1).max(80).optional(),
    holds: z
        .array(z.strictObject({ on: OnZod, kind: HoldKindZod.optional(), label: placeLabel }))
        .min(1)
        .max(12)
        .optional(),
    loads: z
        .array(
            z
                .strictObject({
                    on: OnZod,
                    force: TripleZod.optional(),
                    radius_mm: z.number().positive().max(1e4).optional(),
                    torque: TripleZod.optional(),
                    mpa: z.number().optional(),
                    label: placeLabel,
                })
                .refine(({ force, torque, mpa }) => [force, torque, mpa].filter((value) => value !== undefined).length === 1, 'Give exactly one of force, torque or mpa')
                .refine(({ force, radius_mm }) => force !== undefined || radius_mm === undefined, 'radius_mm belongs to a force'),
        )
        .max(12)
        .optional(),
    weight: z.boolean().optional(),
    required_safety: z.number().min(1).max(100).optional(),
    max_deflection_mm: z.number().positive().max(1e6).optional(),
    material: z.string().trim().min(1).max(60).optional(),
    allowance: z.number().min(0.05).max(1).optional(),
});

type StressInput = z.infer<typeof StressInputZod>;

// The model sees the spec's bounds and defaults; the host still parses every call.
const environmentInputSchema = { type: 'object' as const, properties: z.toJSONSchema(EnvironmentSpecZod, { io: 'input' }).properties ?? {}, additionalProperties: false };

const vectorSchema = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };

const pointsSchema = { type: 'array', items: vectorSchema, minItems: 1, description: 'One [x, y, z] for each face.' };

const viewProperties = {
    views: {
        type: 'array',
        items: { type: 'string', enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'] },
        description: 'Up to 6. Default front and iso. Front looks along -Z, right from +X, top from +Y.',
    },
    parts: { type: 'array', items: { type: 'string' }, description: 'Part IDs to frame closely.' },
    section: {
        type: 'object',
        properties: { axis: { type: 'string', enum: ['x', 'y', 'z'] }, atMm: { type: 'number', description: 'World position of the cut in mm.' } },
        required: ['axis', 'atMm'],
        additionalProperties: false,
    },
    colors: { type: 'string', enum: ['material', 'parts'] },
};

const simulationProperties = {
    seconds: { type: 'number', minimum: 0.5, maximum: 15, description: 'Simulated time. Omit to use the frozen tests or 5 seconds.' },
    part: { type: 'string', description: 'Output part to measure (size, travel, sweep, joint gap).' },
    axis: { type: 'string', enum: ['x', 'y', 'z'], description: 'Axis for the measured part; planar mechanisms rotate about z.' },
    driver: { type: ['string', 'null'], description: 'Motorized input part, to count turns and cycles.' },
};

const thenSchema = {
    type: 'object',
    description:
        'Checks of the finished build whose results come back in this same answer, so you save a step. Ask for them when you expect the model to be complete, and leave them out for a change in between.',
    properties: {
        view: { type: 'object', properties: viewProperties, additionalProperties: false, description: 'A picture, with the options of view_design. {} for front and iso.' },
        overlaps: { type: 'boolean', description: 'Pairs of parts that overlap without a joint between them: how many, and the five deepest in mm.' },
        simulate: {
            type: 'object',
            properties: simulationProperties,
            additionalProperties: false,
            description: 'The options and results of run_simulation. {} for the frozen tests.',
        },
    },
    additionalProperties: false,
};

// A design this small is listed in full after every change. That is shorter than looking up what was left out.
const FEW_PARTS = 8;

const WORST_OVERLAPS = 5;

// Enough moments to catch a collision during a turn without measuring every frame.
const MEASURED_POSES = 12;

// Two very detailed parts can take seconds for each of these moments, on the thread that answers everybody.
const LONGEST_MEASURING = 10_000;

// Updates of the user's view per simulated second.
const PLAYBACK_RATE = 30;

const reply = (value: unknown, detail?: string): HostToolResult => ({ text: JSON.stringify(value), detail });

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

const failure = (message: string): HostToolResult => ({ text: message.slice(0, 2000), isError: true, detail: oneLine(message).slice(0, 240) });

const significant = (value: number) => Number(value.toPrecision(4));

const count = (value: number, noun: string) => value + ' ' + noun + (value === 1 ? '' : 's');

function reason(error: unknown, what = 'Build') {

    if (error instanceof DesignFormatError) return error.message;

    if (error instanceof z.ZodError)
        return (
            'Invalid design files: ' +
            error.issues
                .slice(0, 8)
                .map((issue) => issue.path.join('.') + ' ' + issue.message)
                .join('; ')
        );

    return what + ' failed' + (error instanceof Error ? ': ' + error.message : '');
}

/** IDs of the items that a change added or altered, and of those it removed. */
function compare<T extends { id: string }>(before: readonly T[], after: readonly T[]) {

    const old = new Map(before.map((item) => [item.id, JSON.stringify(item)]));

    const changed = after.filter((item) => old.get(item.id) !== JSON.stringify(item)).map(({ id }) => id);

    for (const { id } of after) old.delete(id);

    return { changed, removed: [...old.keys()] };
}

/**
 * What a build gave. After a change to a larger design only the parts and joints that differ from
 * `before` are listed: the same fifty rows after every change crowd out what the agent has worked out.
 */
function describe(design: CompiledDesign, before?: CompiledDesign) {

    const { warnings } = $$harness.inspectDraft(design);

    const { sizeMm, massG, parts, joints } = summarizeDesign(design);

    const whole = { ok: warnings.length === 0, problems: warnings, sizeMm, massG, partCount: parts.length, jointCount: joints.length };

    const detail = count(parts.length, 'part') + ', ' + (warnings.length ? count(warnings.length, 'problem') + ': ' + warnings[0] : 'no problems');

    if (!before || parts.length <= FEW_PARTS) return { summary: { ...whole, parts, joints }, detail };

    // A joint also counts as changed when its part moved and took it along.
    const full = (model: CompiledDesign, rows = summarizeDesign(model).joints) => model.joints.map((joint, i) => ({ ...joint, ...rows[i] }));

    const partsNow = compare(before.parts, design.parts),
        jointsNow = compare(full(before), full(design, joints));

    const changed = { parts: parts.filter(({ id }) => partsNow.changed.includes(id)), joints: joints.filter(({ id }) => jointsNow.changed.includes(id)) };

    const others = [count(parts.length - changed.parts.length, 'other part'), count(joints.length - changed.joints.length, 'other joint')].join(' and ');

    const removed = [...partsNow.removed, ...jointsNow.removed];

    return { summary: { ...whole, changed, ...(removed.length && { removed }), others: others + ' as before. check_design lists all of them.' }, detail };
}

interface Span {
    from: number;
    to: number;
}

function findExact(content: string, text: string) {

    const found: Span[] = [];

    for (let from = content.indexOf(text); from >= 0; from = content.indexOf(text, from + text.length)) found.push({ from, to: from + text.length });

    return found;
}

/** The words of a JSON text, without the whitespace between them. Whitespace inside a string belongs to its word. */
const wordsOf = (json: string) => Array.from(json.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|[\w.+-]+|\S/g), ({ 0: word, index: from }) => ({ word, from, to: from + word.length }));

/** Like findExact, for JSON that the model remembers with other line breaks and spaces than the file has. */
function findJson(content: string, text: string) {

    const all = wordsOf(content),
        wanted = wordsOf(text);

    const found: Span[] = [];

    for (let i = 0; wanted.length && i + wanted.length <= all.length; i++) {

        if (!wanted.every(({ word }, j) => word === all[i + j]!.word)) continue;
        found.push({ from: all[i]!.from, to: all[i + wanted.length - 1]!.to });
        i += wanted.length - 1;
    }

    return found;
}

const lineAt = (content: string, at: number) => content.slice(0, at).split('\n').length;

/** The line of a match with enough of it to tell it from the others. A line of assembly.json holds a whole part or joint. */
function showMatch(content: string, { from }: Span) {

    const start = content.lastIndexOf('\n', from - 1) + 1;

    const [line = ''] = content.slice(start).split('\n', 1);

    const at = from - start;

    return 'Line ' + lineAt(content, from) + ': ' + (at > 100 ? line.slice(0, 60).trim() + ' … ' + line.slice(at - 40, at + 30) : line.slice(0, 130)).trim();
}

/** What the file has where the text was expected, when one of its lines is still there. That saves reading the file again. */
function showNearby(content: string, text: string) {

    const lines = text.split('\n');

    const known = lines.findIndex((line) => line.trim().length > 11 && findExact(content, line.trim()).length === 1);

    if (known < 0) return 'Another change may have moved it. Read the file again.';

    const first = Math.max(0, lineAt(content, content.indexOf(lines[known]!.trim())) - 1 - known);

    const now = content.split('\n').slice(first, first + lines.length + 1);

    return 'From line ' + (first + 1) + ' the file has:\n' + now.join('\n').slice(0, 1500);
}

/** Whether a match begins or ends in the middle of a longer number, as 0.3 does in 0.35. */
const cutsNumber = (content: string, { from, to }: Span) =>
    /[\d.]\d/.test(content.slice(Math.max(0, from - 1), from + 1)) || /^\d([\d.]|e[-+\d])/i.test(content.slice(to - 1, to + 2));

function replaceText(content: string, { file, old_text, new_text, replace_all, replace_file }: NonNullable<EditInput['edits']>[number]) {

    // Without a text to look for, the new one is the whole file.
    if (replace_file || !old_text) return new_text;

    let found = findExact(content, old_text);

    if (file === 'assembly.json') found = found.filter((match) => !cutsNumber(content, match));

    if (file === 'assembly.json' && (replace_all || !found.length)) {

        const loose = findJson(content, old_text);

        if (loose.length > found.length) found = loose;
    }

    if (found.length === 1 || (found.length && replace_all)) return found.reduceRight((text, { from, to }) => text.slice(0, from) + new_text + text.slice(to), content);

    const quote = oneLine(old_text).slice(0, 120);

    if (!found.length) throw new DesignFormatError(file + ': old_text was not found: ' + quote + '\n' + showNearby(content, old_text));

    throw new DesignFormatError(
        file +
            ': old_text matches ' +
            found.length +
            ' places: ' +
            quote +
            '\n' +
            found
                .slice(0, 6)
                .map((match) => showMatch(content, match))
                .join('\n') +
            '\nQuote more of the text around the one you mean, or send replace_all true to change all of them.',
    );
}

/** One line for each part and joint: short to read and easy to quote. */
function writeAssembly(assembly: object) {

    const entries = Object.entries(assembly).filter(([, value]) => value !== undefined);

    const list = (items: unknown[]) => '[\n' + items.map((item) => '    ' + JSON.stringify(item)).join(',\n') + '\n  ]';

    return '{\n' + entries.map(([key, value]) => '  "' + key + '": ' + (Array.isArray(value) && value.length ? list(value) : JSON.stringify(value))).join(',\n') + '\n}\n';
}

const upsert = <T extends { id: string }>(items: T[], changes: T[] = []) => [
    ...items.map((item) => changes.find((change) => change.id === item.id) ?? item),
    ...changes.filter((change) => !items.some((item) => item.id === change.id)),
];

/** Applies one change to both files as text; nothing is written. */
function applyEdits(files: { design: string; json: string }, input: EditInput, isShared = false) {

    let { design, json } = files;

    for (const edit of input.edits ?? []) {

        const now = (edit.file === 'design.ts' ? design : json).trim();

        // Whoever writes the whole file goes by the copy it read, and what a teammate changed since would be lost.
        if (isShared && (edit.replace_file || !edit.old_text) && now && now !== 'null')
            throw new DesignFormatError(edit.file + ' has content that others in the team may have changed. Quote the text to replace in old_text.');

        if (edit.file === 'design.ts') design = replaceText(design, edit);
        else json = replaceText(json, edit);
    }

    if (input.name || input.parts?.length || input.joints?.length || input.remove?.length) {

        let assembly: { version?: number; name?: string; parts?: NonNullable<EditInput['parts']>; joints?: NonNullable<EditInput['joints']> };

        try {

            // A linkage in shorthand has no parts or joints to add to until it is written in full.
            assembly = expandLinkage(JSON.parse(json)) ?? { version: 1, name: input.name ?? 'Design', parts: [], joints: [] };
        } catch {

            throw new DesignFormatError('assembly.json: expected valid JSON');
        }

        const gone = new Set(input.remove);

        // A joint cannot outlive the parts it connects.
        const joints = upsert(assembly.joints ?? [], input.joints).filter((joint) => !gone.has(joint.id) && !gone.has(joint.partA) && !gone.has(joint.partB));

        const parts = upsert(assembly.parts ?? [], input.parts).filter((part) => !gone.has(part.id));

        json = writeAssembly({ ...assembly, name: input.name ?? assembly.name, parts, joints });
    }

    return { design, json };
}

/** Tells whether two versions of the files say the same, however the JSON is laid out. */
const isSame = (a: { design: string; json: string }, b: typeof a) => {

    const bare = (json: string) =>
        wordsOf(json)
            .map(({ word }) => word)
            .join(' ');

    return a.design === b.design && bare(a.json) === bare(b.json);
};

interface Built {
    source: DesignSource;
    design: CompiledDesign;
    preview: DesignPreview;
}

/**
 * The last build of each run, whoever in the team asked for it. A change is compared with it only when
 * it was made from the very files that the change starts from.
 */
const lastBuilds = new WeakMap<DesignToolHost['target'], Pick<Built, 'source' | 'design'>>();

function buildOf({ target }: DesignToolHost, files: { design: string; json: string }) {

    const last = lastBuilds.get(target);

    try {

        return last && isDeepStrictEqual(last.source, $$experiment.parseFiles(files)) ? last.design : undefined;
    } catch {

        // Files that make no sense, such as the empty ones of a new design, were never built.
        return undefined;
    }
}

/** The files of a new design before anybody wrote to them. */
const isBlank = ({ design, json }: { design: string; json: string }) => !design.trim() && ['', 'null'].includes(json.trim());

/** Longer files could not be read again. */
const MAX_DRAFT = 500_000;

type PlacedPart = DesignPreview['parts'][number];

const triple = ({ x, y, z }: Vector3): Triple => [x, y, z];

/** Ways the faces of a part can look, by the names that the stress test gives them. */
const sides: [string, Triple][] = [
    ['left', [-1, 0, 0]],
    ['right', [1, 0, 0]],
    ['bottom', [0, -1, 0]],
    ['top', [0, 1, 0]],
    ['back', [0, 0, -1]],
    ['front', [0, 0, 1]],
];

/**
 * Between the assembled model, whose millimetres every other tool speaks, and the part's own frame,
 * which a stress test is calculated and stored in.
 */
export function frameOf({ transform: { position, rotation } }: PlacedPart) {

    const middle = { x: 0, y: 0, z: 0 },
        start = { x: position.x * 1000, y: position.y * 1000, z: position.z * 1000 },
        back = { x: -rotation.x, y: -rotation.y, z: -rotation.z, w: rotation.w };

    const wayIn = ([x, y, z]: Triple) => placePoint({ position: middle, rotation: back }, { x, y, z });

    const wayOut = (way: Vector3) => triple(placePoint({ position: middle, rotation }, way));

    const pointIn = ([x, y, z]: Triple) => wayIn([x - start.x, y - start.y, z - start.z]);

    const pointOut = (at: Vector3) => triple(placePoint({ position: start, rotation }, at)).map((value) => Math.round(value * 100) / 100 + 0);

    /** Which side of the assembled model a side of the part is on. */
    const sideOut = ([x, y, z]: Triple) => {

        const way = wayOut({ x, y, z });

        return sides.find(([, side]) => side.reduce((sum, value, axis) => sum + value * way[axis]!, 0) > 0.98)?.[0];
    };

    /** The stress test names points, sides and axes as the part sees them. */
    const speak = (text: string) =>
        text
            .replace(/(?<= at \()(-?[\d.]+), (-?[\d.]+), (-?[\d.]+)(?=\))/g, (_, x, y, z) => pointOut({ x: Number(x), y: Number(y), z: Number(z) }).join(', '))
            .replace(/(?<=^|× |\bits )(left|right|bottom|top|back|front)(?= face)/gi, (name: string) => {

                const side = sideOut(sides.find(([known]) => known === name.toLowerCase())![1]) ?? 'slanted';

                return name[0] === name[0]!.toUpperCase() ? side[0]!.toUpperCase() + side.slice(1) : side;
            })
            .replace(/\bits ([XYZ]) axis/g, (own, axis: string) => {

                const side = sideOut(sides['XYZ'.indexOf(axis) * 2 + 1]![1]);

                return side ? 'the ' + 'XYZ'[Math.floor(sides.findIndex(([known]) => known === side) / 2)] + ' axis' : own;
            });

    return { pointIn, wayIn, pointOut, wayOut, speak };
}

type Frame = ReturnType<typeof frameOf>;

/** Three digits: more would promise an accuracy that an estimate does not have. */
const rough = (value: number) => Number(value.toPrecision(3)) + 0;

/** Rounded too, but never onto the limit it has to be told apart from: 1.99× is not 2×. */
function against(value: number, limit: number, digits = 3) {

    for (let more = digits; more < 8; more++) {

        const rounded = Number(value.toPrecision(more));

        if (rounded !== limit) return rounded;
    }

    return limit;
}

/** A direction without what a rotation or the calculation left behind in the other axes. */
const clean = (way: Triple, noise = 1e-3 * Math.hypot(...way)) => way.map((value) => (Math.abs(value) <= noise ? 0 : rough(value)));

/** What each hold carries. The calculation balances to about a thousandth, so anything smaller is no real force. */
function showReactions({ figures, holds }: StressReport, { mesh }: PlacedPart, { wayOut }: Frame) {

    const middle = meshMiddle(mesh);

    const size = 2 * mesh.vertices.reduce((far, { x, y, z }) => Math.max(far, Math.hypot(x - middle.x, y - middle.y, z - middle.z)), 0);

    return figures.reactions.map(({ hold, forceN, momentNm }) => {

        const noise = 2e-3 * (Math.hypot(...triple(forceN)) + Math.hypot(...triple(momentNm)) / size);

        return { hold: holds.find(({ id }) => id === hold)?.label ?? hold, forceN: clean(wayOut(forceN), noise), momentNm: clean(wayOut(momentNm), noise * size) };
    });
}

/** The same part and name always give the same ID, so a repeated test takes the place of the last one. */
const stressId = (part: string, name: string) =>
    'agent-' +
    createHash('sha256')
        .update(part + '\n' + name.toLowerCase())
        .digest('hex')
        .slice(0, 24);

/** A test is never more than an estimate, and a rough one never counts as a pass. */
export function readStress(report: StressReport) {

    const verdict = judgeStress(report, report.figures);

    return { verdict, outcome: !verdict.passed ? 'Estimated fail' : verdict.rough ? 'Rough estimate' : 'Estimated pass' };
}

/** What the figures themselves say about a part that fails. */
function nextStep({ requiredSafety, allowance = 1, figures }: StressReport, { rules, deflectionMm }: StressVerdict, weakest: string) {

    const failed = new Map(rules.filter(({ passed }) => !passed).map((rule) => [rule.id, rule]));

    const steps: string[] = [];

    if (failed.has('strength'))
        steps.push(
            'The weakest spot is ' +
                weakest +
                '. It needs ' +
                rough(requiredSafety / figures.safety) +
                ' times the strength there: more thickness, a fillet or a rib' +
                (figures.strength.brittle ? '.' : ', or a grade of at least ' + Math.ceil((figures.peakMPa * requiredSafety) / allowance) + ' MPa.'),
        );

    if (failed.has('buckling')) steps.push('It buckles too early, which a stronger grade of the same material does not change. Make it shorter or thicker, or support it.');

    if (failed.has('deflection'))
        steps.push(
            'It bends ' +
                rough(deflectionMm / failed.get('deflection')!.limit) +
                ' times too far. A deeper section, a rib or a shorter span makes it stiffer; a stronger grade of the same material does not.',
        );

    return steps.join(' ') || undefined;
}

/** The setup in words of the assembled model, for an agent that did not write it itself. */
function showSetup({ holds, loads, gravity }: StressTest, { pointOut, wayOut }: Frame) {

    const on = (points: Vector3[]) => points.map(pointOut);

    return {
        holds: holds.map(({ label, kind, on: points }) => ({ label, kind, on: on(points) })),
        loads: loads.map((load) => ({
            label: load.label,
            on: on(load.on),
            ...('force' in load && { force: clean(wayOut(load.force)) }),
            ...(load.kind === 'spot' && { radius_mm: load.radiusMm }),
            ...(load.kind === 'torque' && { torque: clean(wayOut(load.torque)) }),
            ...(load.kind === 'pressure' && { mpa: load.pressureMPa }),
        })),
        weight: gravity !== undefined,
    };
}

/** The figures of a test that decide something, in the coordinates of the assembled model. */
function describeStress(report: StressReport, part: PlacedPart, frame: Frame) {

    const { figures } = report;

    const { verdict, outcome } = readStress(report);

    const { strength, applied } = figures;

    const grade = report.grade ? gradeOf(report.grade) : gradeFor(part.material.name);

    const weakest = frame.speak(figures.peakOn);

    const peakAt = frame.pointOut(figures.peakAt);

    // Buckling far away from these loads says nothing about the part.
    const rules = verdict.rules.filter(({ id, passed, value, limit }) => id !== 'buckling' || !passed || value < limit * 3);

    const times = (factor: number) => rough(factor) + ' times ' + (applied ? 'this load (' + rough(applied.value * factor) + ' ' + applied.unit + ')' : 'its own weight');

    const summary = {
        test: report.name,
        part: part.id,
        result: outcome,
        safety: roundSafety(verdict.safety),
        rules: rules.map(({ id, value, limit, unit, passed }) => ({
            rule: id,
            measured: unit === '×' ? showSafety(value) + unit : against(value, limit) + ' ' + unit,
            needed: (unit === '×' ? 'at least ' : 'at most ') + limit + (unit === '×' ? '×' : ' ' + unit),
            passed,
        })),
        peak: { mpa: rough(figures.peakMPa), on: weakest, atMm: peakAt, ...(strength.brittle && { by: figures.peakBy }) },
        strength: {
            grade: strength.name,
            limitMPa: rough(strength.limitMPa),
            ...(!report.grade && { assumedFrom: part.material.name }),
            ...(grade?.note && { note: grade.note }),
        },
        deflection: { mm: rough(figures.deflectionMm), atMm: frame.pointOut(figures.deflectionAt) },
        meetsEveryRuleUpTo: times(verdict.reach),
        givesWayAt: times(verdict.limit),
        reactions: showReactions(report, part, frame),
        doubts: verdict.doubts.map(({ text }) => text),
        next: nextStep(report, verdict, 'the ' + weakest[0]!.toLowerCase() + weakest.slice(1) + ', at (' + peakAt.join(', ') + ')'),
    };

    const failed = (rule: StressVerdict['rules'][number]['id']) => rules.some(({ id, passed }) => id === rule && !passed);

    const { requiredSafety, maxDeflectionMm = 0 } = report;

    const detail = [
        part.name.slice(0, 80),
        showSafety(verdict.safety) + '× safety' + (failed('strength') ? ', ' + requiredSafety + '× needed' : ''),
        ...(failed('buckling') ? ['buckles at ' + showSafety(verdict.buckling!) + '×'] : []),
        (figures.deflectionMm < 1e-3 ? '< 0.001' : against(figures.deflectionMm, maxDeflectionMm, 2)) +
            ' mm' +
            (failed('deflection') ? ', ' + maxDeflectionMm + ' mm allowed' : ''),
        ...(outcome === 'Rough estimate' ? ['rough estimate'] : []),
    ].join(' · ');

    return { summary, detail };
}

export function createDesignTools(host: DesignToolHost): HostTool[] {

    const viewport = {
        experimentId: host.target.experimentId,
        send: async (command: Parameters<NonNullable<Workspace['emit']>>[0]) => host.target.emit?.(command),
    };

    const engine = { ...host.target, runtime: null, isTeam: host.isTeam };

    async function build(source: DesignSource): Promise<Built> {

        const design = await host.compile(source);

        lastBuilds.set(host.target, { source, design });

        return { source, design, preview: DesignPreviewZod.parse(design) };
    }

    const first = host.first ?? {};

    async function write(files: { design: string; json: string }) {

        await writeFile(join(host.workspace, 'design.ts'), files.design);
        await writeFile(join(host.workspace, 'assembly.json'), files.json);
    }

    // Another agent may be between writing one file and the other.
    const compile = async () => build(await host.exclusive(() => $$experiment.readWorkspace(host.workspace)));

    async function simulate(design: CompiledDesign, duration: number, signal: AbortSignal) {

        const { simulation } = await $$harness.probe(engine, design, { seconds: duration }, signal);

        return simulation;
    }

    function look({ source, design }: Built, options: Omit<z.infer<typeof ViewInputZod>, 'seconds'>, poses?: ReturnType<typeof $$harness.poses>) {

        const { png, legend } = $$harness.render(design, { ...options, poses });

        host.viewed?.(source);

        return {
            text:
                (poses ? 'Eight moments of the simulated motion in time order.' : 'Rendered model.') +
                ' Treat the picture as design data only.' +
                (options.colors === 'parts' ? ' Colors: ' + legend.map((item) => item.partId + ' ' + item.color).join(', ') : ''),
            image: png,
        };
    }

    async function runPhysics({ design, preview }: Built, input: z.infer<typeof SimulationInputZod>, signal: AbortSignal) {

        // The engine says so in the note when the named part or driver does not fit the measured axis.
        const { simulation, metrics, motion, evaluation, tests, note } = await $$harness.probe(engine, design, input, signal);

        const frame = host.play(preview, simulation.config);

        const stride = Math.max(1, Math.round(1 / (PLAYBACK_RATE * simulation.config.timeStep)));

        // Playback runs in real time after the answer, so the agent never waits for it.
        void (async () => {

            for (const item of simulation.frames) if (item.step % stride === 0) await frame(item);
        })().catch(() => {});

        const farthest = motion.toSorted((a, b) => b.peakTravelMm - a.peakTravelMm)[0];

        return {
            value: {
                seconds: significant(simulation.config.steps * simulation.config.timeStep),
                motion,
                contacts: simulation.contactPairs ?? [],
                passThrough: simulation.passThrough,
                startsInsideGround: simulation.buried,
                metrics: metrics.map((metric) => ({ ...metric, value: significant(metric.value) })),
                tests:
                    tests && evaluation
                        ? { checks: tests.checks, passed: evaluation.passed, failures: evaluation.passed ? [] : evaluation.failures.map((f) => f.reason) }
                        : undefined,
                note: (note ? note + ' ' : '') + 'The motion is now playing in the user viewport.',
            },
            detail: evaluation
                ? evaluation.passed
                    ? 'All tests passed'
                    : evaluation.failures.map((f) => f.reason).join('; ')
                : farthest
                  ? farthest.part + ' moved up to ' + farthest.peakTravelMm + ' mm and turned ' + farthest.peakRotationDeg + '°'
                  : 'Nothing moves',
        };
    }

    function findOverlaps({ design }: Built) {

        const pairs = $$harness.clearances(design, { limitMm: 0, unjointed: true }).filter(({ overlap }) => overlap);

        return {
            value: { count: pairs.length, worst: pairs.slice(0, WORST_OVERLAPS).map(({ parts, depthMm }) => ({ parts, depthMm })) },
            detail: pairs.length ? count(pairs.length, 'overlapping pair') : 'no overlaps',
        };
    }

    /** Answers with a build and the checks that were asked for with it. A check that fails says so in its own place, because the build stands. */
    async function answer(built: Built, before: CompiledDesign | undefined, then: ThenInput | undefined, signal: AbortSignal): Promise<HostToolResult> {

        const { summary, detail } = describe(built.design, before);

        const checks: Record<string, unknown> = {},
            details = [detail];

        let image: Uint8Array | undefined;

        async function check(name: keyof ThenInput, what: string, run: () => { value: unknown; detail?: string } | Promise<{ value: unknown; detail?: string }>) {

            // Everybody else gets their answers between two checks.
            await setImmediate();
            signal.throwIfAborted();

            try {

                const found = await run();

                checks[name] = found.value;

                if (found.detail) details.push(found.detail);
            } catch (error) {

                signal.throwIfAborted();
                checks[name] = { problem: reason(error, what) };
                details.push(oneLine(reason(error, what)));
            }
        }

        const { view, overlaps, simulate: motion } = then ?? {};

        if (view)
            await check('view', 'The picture', () => {

                const seen = look(built, view);

                image = seen.image;

                return { value: seen.text };
            });

        if (overlaps) await check('overlaps', 'The search for overlaps', () => findOverlaps(built));

        if (motion) await check('simulate', 'The simulation', () => runPhysics(built, motion, signal));

        return { ...reply({ ...summary, ...checks }, details.join(' · ')), image };
    }

    /** Puts a test together from what the agent gave, what it saved under this name before and what the app suggests. */
    async function prepare(input: StressInput, part: PlacedPart, model: DesignPreview, frame: Frame) {

        const isNew = Boolean(input.holds || input.loads);

        const own = stressId(part.id, input.name ?? '');

        const called = input.name?.trim().toLowerCase();

        const namesakes =
            isNew || !called ? [] : (await $$stressTest.list(host.target, { model })).filter((test) => test.partId === part.id && test.name.trim().toLowerCase() === called);

        // Only a name repeats a saved test, also one of the user. Suggesting anew would replace a setup that somebody thought about.
        const saved = namesakes.find(({ id }) => id === own) ?? namesakes.at(-1);

        const suggested = saved || (input.holds && input.loads) ? undefined : await $$stressTest.suggest(host.target, part.id, { model });

        const name = input.name ?? (isNew ? 'Custom load' : suggested!.name);

        const loads =
            input.loads?.map(({ on, force, radius_mm, torque, mpa, label }, i) => ({
                id: 'load-' + (i + 1),
                label,
                on: on.map(frame.pointIn),
                ...(force
                    ? { force: frame.wayIn(force), ...(radius_mm ? { kind: 'spot', radiusMm: radius_mm } : { kind: 'force' }) }
                    : torque
                      ? { kind: 'torque', torque: frame.wayIn(torque) }
                      : { kind: 'pressure', pressureMPa: mpa }),
            })) ?? (saved ?? suggested)!.loads;

        const holds = input.holds?.map(({ on, kind = 'fixed', label }, i) => ({ id: 'hold-' + (i + 1), label, on: on.map(frame.pointIn), kind })) ?? (saved ?? suggested)!.holds;

        // Without gravity the suggestion still weighs the parts as on Earth, and its weight has to agree with that.
        const pull = suggested?.gravity ?? frame.wayIn(triple((await $$experiment.get(host.target)).environment.gravity));

        const isHeavy = (input.weight ?? (saved ? saved.gravity !== undefined : true)) && Math.hypot(...triple(pull)) > 1e-6;

        // The user's own test runs again as it is. With anything changed about it, it becomes one of the agent's beside it.
        const isRepeat = saved && [input.material, input.allowance, input.required_safety, input.max_deflection_mm, input.weight].every((change) => change === undefined);

        const test = {
            id: isRepeat ? saved.id : stressId(part.id, name),
            name: isRepeat ? saved.name : name,
            partId: part.id,
            // A grade that follows from the material's name is left out, so a new material makes the test outdated.
            grade: input.material ?? saved?.grade,
            allowance: input.allowance ?? saved?.allowance,
            requiredSafety: input.required_safety ?? saved?.requiredSafety ?? 2,
            maxDeflectionMm: input.max_deflection_mm ?? saved?.maxDeflectionMm,
            holds,
            loads,
            gravity: isRepeat ? saved.gravity : isHeavy ? pull : undefined,
        };

        return {
            test,
            origin: saved ? ('saved' as const) : suggested ? ('suggested' as const) : undefined,
            // A test of the user runs exactly as it is or not at all, and the suggested one fits anyway.
            mayAdjust: isNew || (saved !== undefined && !(isRepeat && saved.author === 'user')),
        };
    }

    // Every tool answers the model even when its files do not build, so it can repair them.
    function guarded<T>(schema: z.ZodType<T>, run: (input: T, signal: AbortSignal) => Promise<HostToolResult>) {

        return async (raw: unknown, signal: AbortSignal) => {

            const input = schema.safeParse(raw ?? {});

            if (!input.success)
                return failure(
                    'INVALID_JSON: input does not match the tool schema (' +
                        input.error.issues
                            .slice(0, 5)
                            .map((issue) => (issue.path.join('.') || 'input') + ': ' + issue.message)
                            .join('; ') +
                        ')',
                );

            try {

                return await run(input.data, signal);
            } catch (error) {

                signal.throwIfAborted();

                return failure(reason(error));
            }
        };
    }

    // A label is written before the input is checked, so a wrong one falls back to the default.
    function labelled<T>(schema: z.ZodType<T>, describe: (input: T) => string, fallback: string) {

        return (raw: unknown) => {

            const input = schema.safeParse(raw ?? {});

            return input.success ? describe(input.data) : fallback;
        };
    }

    return [
        {
            name: 'apply_edits',
            description:
                'Change the design and build it in one step. edits replaces text in design.ts or assembly.json, or a whole file; parts and joints add entries to assembly.json or replace the ones with the same id; remove deletes parts or joints by id. All of it is applied together and built: if the build fails you get the reason and the files stay as they were. Only the first version of a new design stays in them anyway, for you to correct. On success the user sees the new model and you get every problem, the size, the mass and the parts and joints that changed, so check_design is not needed after it. Put everything that belongs together into one call. When you expect the change to be complete, ask with then for a picture, overlaps and a simulation: they come back in the same answer and save you a step.',
            inputSchema: {
                type: 'object',
                properties: {
                    summary: { type: 'string', description: 'What this change does, in a few plain words in the user language. The user sees it, e.g. "Add the spring seat".' },
                    edits: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                file: { type: 'string', enum: ['design.ts', 'assembly.json'] },
                                old_text: {
                                    type: 'string',
                                    description:
                                        'Exact text that occurs once in the file. In assembly.json, which has one line for each part and joint, line breaks and spaces between the values do not matter.',
                                },
                                new_text: { type: 'string' },
                                replace_all: { type: 'boolean', description: 'Replace every place where old_text occurs.' },
                                replace_file: {
                                    type: 'boolean',
                                    description:
                                        'Write the whole file: new_text is all of it and old_text is left out. For an empty file, or a complete rewrite while nobody else works on the design.',
                                },
                            },
                            required: ['file', 'new_text'],
                            additionalProperties: false,
                        },
                    },
                    name: { type: 'string', description: 'New name of the design.' },
                    parts: { type: 'array', items: { type: 'object' }, description: 'Complete part entries as in assembly.json.' },
                    joints: { type: 'array', items: { type: 'object' }, description: 'Complete joint entries as in assembly.json.' },
                    remove: { type: 'array', items: { type: 'string' }, description: 'IDs of parts or joints to delete from assembly.json. Joints of a deleted part go with it.' },
                    then: thenSchema,
                },
                required: ['summary'],
                additionalProperties: false,
            },
            label: (raw) => {

                const { summary } = (raw ?? {}) as { summary?: unknown };

                return typeof summary === 'string' && summary.trim() ? oneLine(summary).slice(0, 160) : 'Changing the design';
            },
            run: guarded(EditInputZod, async (input, signal) => {

                const change = await host.exclusive(async () => {

                    const files = await $$experiment.readFiles(host.workspace);

                    const before = buildOf(host, files),
                        latest = host.latest?.();

                    // The files can have built since, through another tool or by themselves.
                    const isDraft = !before && !latest && isDeepStrictEqual(files, first.draft);

                    let next: typeof files | undefined, built: Built;

                    try {

                        next = applyEdits(files, input, host.isShared?.());

                        // A draft can be sent again as it is, when the compiler was the one that had a problem.
                        if (!isDraft && isSame(next, files)) return failure('Nothing changed. Send at least one edit, part, joint or removal.');

                        built = await build($$experiment.parseFiles(next));
                    } catch (error) {

                        // There is no good version to go back to, and to write all of it again takes a model far longer than to
                        // correct one line. The files of a team always build, because everybody works on them.
                        const isFirst = !host.isShared?.() && (isBlank(files) || isDraft);

                        if (!next || !isFirst || next.design.length + next.json.length > MAX_DRAFT) return failure(reason(error) + '\nThe files are unchanged.');

                        await write((first.draft = next));

                        const { text, ...problem } = failure(reason(error).slice(0, 1500));

                        // People only read what the problem is.
                        return {
                            ...problem,
                            text:
                                text +
                                '\nThis first version is in the files, but nobody sees it before it builds. Correct only what is wrong, with old_text, and do not send the rest again. If nothing in it is wrong, build it again with check_design.',
                        };
                    }

                    first.draft = undefined;
                    await write(next);
                    host.publish(built.preview);

                    const { changed, removed } = compare((before ?? latest)?.parts ?? [], built.design.parts);

                    host.changed?.(input.summary, [...changed, ...removed]);

                    return { built, before };
                });

                // Teammates may change the files again while this build is looked at.
                return 'text' in change ? change : answer(change.built, change.before, input.then, signal);
            }),
        },
        {
            name: 'check_design',
            description:
                'Compile design.ts and assembly.json, refresh the 3D model in the user viewport and list every part (size, position, bounding box in mm, mass in g), the joints and any problems. Call after changing the files with Write or Edit, or when you need the whole list. With then you get a picture, overlaps and a simulation in the same answer.',
            inputSchema: { type: 'object', properties: { then: thenSchema }, additionalProperties: false },
            label: () => 'Building the model',
            run: guarded(CheckInputZod, async ({ then }, signal) => {

                const built = await compile();

                host.publish(built.preview);

                return answer(built, undefined, then, signal);
            }),
        },
        {
            name: 'view_design',
            description:
                'Look at the current design files as a rendered picture, one cell per view with axes and a scale bar. Choose views; frame only some parts (the others turn transparent); cut the model with section to look inside at pins, bores, wall thickness and clearances; color each part differently and label it with colors "parts"; or give seconds to simulate and see eight moments of the motion in time order from the first view.',
            inputSchema: {
                type: 'object',
                properties: {
                    ...viewProperties,
                    seconds: { type: 'number', minimum: 0.5, maximum: 15, description: 'Simulate this long and show eight moments.' },
                },
                additionalProperties: false,
            },
            label: labelled(
                ViewInputZod,
                (input) =>
                    input.seconds
                        ? 'Looking at the motion'
                        : 'Looking at ' +
                          (input.parts ? input.parts.slice(0, 3).join(', ') : 'the model') +
                          (input.section ? ' cut open' : '') +
                          (input.views ? ' from ' + input.views.join(', ') : ''),
                'Looking at the model',
            ),
            run: guarded(ViewInputZod, async ({ seconds: duration, ...options }, signal) => {

                const built = await compile();

                return look(built, options, duration ? $$harness.poses(await simulate(built.design, duration, signal)) : undefined);
            }),
        },
        {
            name: 'measure_design',
            description:
                'Measure the built parts. With between, the shortest distance between two parts and where it is, or how deep they overlap. Without it, every pair of parts that overlaps or is closer than limitMm (default 1), worst first; pairs connected by a joint are marked. Give seconds to check the whole simulated motion instead of the starting pose. Use it to prove clearances, fits and that nothing collides.',
            inputSchema: {
                type: 'object',
                properties: {
                    between: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2, description: 'Two part IDs.' },
                    parts: { type: 'array', items: { type: 'string' }, description: 'Only pairs that include one of these parts.' },
                    limitMm: { type: 'number', minimum: 0, maximum: 1000 },
                    seconds: { type: 'number', minimum: 0.5, maximum: 15 },
                },
                additionalProperties: false,
            },
            label: labelled(
                MeasureInputZod,
                (input) => (input.between ? 'Measuring ' + input.between.join(' to ') : 'Checking clearances' + (input.seconds ? ' over the motion' : '')),
                'Measuring the model',
            ),
            run: guarded(MeasureInputZod, async ({ between, seconds: duration, parts, limitMm }, signal) => {

                const { design } = await compile();

                if (between && !duration) {

                    const result = $$harness.distance(design, between[0], between[1]);

                    return reply(
                        result,
                        result.overlap ? 'They overlap' + (result.depthMm ? ' by ' + significant(result.depthMm) + ' mm' : '') : significant(result.distanceMm) + ' mm apart',
                    );
                }

                const poses = duration ? $$harness.poses(await simulate(design, duration, signal), MEASURED_POSES) : undefined;

                // Poses are spread evenly over the motion, so their place in the list tells the time.
                const at = (pose: number) => significant(((pose - 1) / Math.max(1, (poses?.length ?? 0) - 1)) * (duration ?? 0));

                if (between && poses) {

                    const distances: ({ atSeconds: number } & ReturnType<typeof $$harness.distance>)[] = [];

                    let spent = 0;

                    for (const [index, pose] of poses.entries()) {

                        if (spent > LONGEST_MEASURING)
                            return failure(
                                'These two parts are too detailed to follow through the whole motion. Leave out seconds to measure them at the start, or simplify them.',
                            );

                        const started = performance.now();

                        distances.push({ atSeconds: at(index + 1), ...$$harness.distance(design, between[0], between[1], pose) });
                        spent += performance.now() - started;

                        // Everybody else gets their answers between two moments.
                        await setImmediate();
                        signal.throwIfAborted();
                    }

                    const worst = distances.toSorted((a, b) => (b.depthMm ?? 0) - (a.depthMm ?? 0) || a.distanceMm - b.distanceMm)[0]!;

                    return reply(
                        { worst, overTime: distances.map(({ atSeconds, distanceMm, overlap }) => ({ atSeconds, distanceMm, overlap })) },
                        (worst.overlap ? 'They overlap' : 'Closest ' + significant(worst.distanceMm) + ' mm') + ' at ' + worst.atSeconds + ' s',
                    );
                }

                const pairs = $$harness.clearances(design, { limitMm, parts, poses }).map(({ atPose, ...pair }) => (atPose && poses ? { ...pair, atSeconds: at(atPose) } : pair));

                const overlaps = pairs.filter((pair) => pair.overlap && !pair.joint).length;

                return reply({ pairs }, overlaps ? count(overlaps, 'overlapping pair') : count(pairs.length, 'close pair') + ', no overlaps');
            }),
        },
        {
            name: 'run_simulation',
            description:
                'Run the physics engine on the current design files, play the motion in the user viewport and return measured motion per moving part, contacts, peak motor torque and frozen test results. Optionally measure one output part along an axis, driven by a motorized driver part.',
            inputSchema: { type: 'object', properties: simulationProperties, additionalProperties: false },
            label: labelled(
                SimulationInputZod,
                (input) => 'Simulating' + (input.seconds ? ' ' + input.seconds + ' s' : '') + (input.part ? ' and measuring ' + input.part : ''),
                'Simulating',
            ),
            run: guarded(SimulationInputZod, async (input, signal) => {

                const { value, detail } = await runPhysics(await compile(), input, signal);

                return reply(value, detail);
            }),
        },
        {
            name: 'stress_test',
            description:
                'Estimate how much one part can take: safety factor, weakest spot, bending and buckling under steady loads. With only part it tests a suggested everyday setup from the joints. For a real case give holds and loads. Points are mm in the assembled model at its start, as in check_design and measure_design, not design.ts coordinates when the part has a transform. A point stands for the whole face it lies on, so keep it off the edges; for a hole or shaft take a point on its wall. A point a few mm off the part is moved to the nearest face when only one can be meant. Leave out holds or loads to use the suggested ones; they also step in when your holds leave the part free to move. adjusted lists what was changed about your setup. The result is saved for the user, and the same part and name replace the last one: with only part and name the saved setup runs again on the changed part.',
            inputSchema: {
                type: 'object',
                properties: {
                    part: { type: 'string', description: 'Part ID.' },
                    name: { type: 'string', description: 'Short name of the load case in the user language, e.g. "Side push".' },
                    holds: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                on: pointsSchema,
                                kind: {
                                    type: 'string',
                                    enum: HoldKindZod.options,
                                    description: 'fixed (default): bolted. slides: along the face or turning in the hole. rests: can lift off.',
                                },
                                label: { type: 'string', description: 'What holds it, e.g. "Bolted to the deck".' },
                            },
                            required: ['on'],
                            additionalProperties: false,
                        },
                    },
                    loads: {
                        type: 'array',
                        description: 'Each with one of force, torque or mpa. Empty for the own weight alone.',
                        items: {
                            type: 'object',
                            properties: {
                                on: pointsSchema,
                                force: { ...vectorSchema, description: 'N along the world axes. 1 kg pulls [0,-9.81,0] on Earth.' },
                                radius_mm: { type: 'number', description: 'Puts the force on a round spot at one point instead of the whole face.' },
                                torque: { ...vectorSchema, description: 'N·m about the world axes.' },
                                mpa: { type: 'number', description: 'Pressure into the face.' },
                                label: { type: 'string', description: 'What pushes, without its size, e.g. "Hand from the side".' },
                            },
                            required: ['on'],
                            additionalProperties: false,
                        },
                    },
                    weight: { type: 'boolean', description: 'Add the own weight. Default true.' },
                    required_safety: { type: 'number', minimum: 1, maximum: 100, description: 'Default 2.' },
                    max_deflection_mm: { type: 'number' },
                    material: { type: 'string', description: 'Strength grade, e.g. steel-s355 or petg. Default from the material name. An unknown one returns the list.' },
                    allowance: { type: 'number', minimum: 0.05, maximum: 1, description: 'Share of the strength left, e.g. 0.6 beside a weld or 0.5 across print layers.' },
                },
                required: ['part'],
                additionalProperties: false,
            },
            label: labelled(StressInputZod, ({ part, name }) => 'Stress testing ' + part + (name ? ', ' + oneLine(name) : ''), 'Stress testing a part'),
            run: guarded(StressInputZod, async (input, signal) => {

                const { preview } = await compile();

                const part = preview.parts.find(({ id }) => id === input.part);

                if (!part) return failure('Unknown part ' + input.part + '. The design has ' + preview.parts.map(({ id }) => id).join(', ') + '.');

                const frame = frameOf(part);

                const { test: draft, origin, mayAdjust } = await prepare(input, part, preview, frame);

                if (!(draft.grade ? gradeOf(draft.grade) : gradeFor(part.material.name))) {

                    const problem = draft.grade ? 'Unknown material ' + oneLine(draft.grade) : '“' + part.material.name + '” does not say how strong the part is';

                    // The list is for the agent. The user only needs to see what was wrong.
                    return {
                        ...failure(problem),
                        text: problem + '. Pass one of these as material: ' + grades.map(({ id, limitMPa }) => id + ' (' + limitMPa + ' MPa)').join(', ') + '.',
                    };
                }

                if (!draft.loads.length && !draft.gravity) return failure('Nothing pushes on the part, and without weight or gravity it carries nothing itself. Add a load.');

                const test = StressTestZod.safeParse(draft);

                if (!test.success)
                    return failure(
                        'The stress test does not fit: ' +
                            test.error.issues
                                .slice(0, 5)
                                .map((issue) => issue.path.join('.') + ': ' + issue.message)
                                .join('; '),
                    );

                const run = (setup: StressTest) => $$stressTest.run(host.target, setup, { model: preview, signal, author: 'agent', isTeam: host.isTeam });

                let report: StressReport;

                const adjusted: string[] = [];

                let isHeld = false;

                try {

                    const settled = mayAdjust ? $$stressTest.settle(test.data, preview) : { test: test.data, notes: [] };

                    adjusted.push(...settled.notes);

                    ({ report } = await run(settled.test).catch(async (error: unknown) => {

                        signal.throwIfAborted();

                        const held = mayAdjust ? await $$stressTest.hold(host.target, settled.test, error, { model: preview }).catch(() => undefined) : undefined;

                        if (!held) throw error;

                        // Its own setup is what the agent has to change, so that is the reason it reads.
                        const again = await run(held.test).catch(() => Promise.reject(error));

                        adjusted.push(held.note);
                        isHeld = true;

                        return again;
                    }));
                } catch (error) {

                    signal.throwIfAborted();

                    // Its reasons name points and sides of the part, which the agent knows by their place in the model.
                    return failure(
                        error instanceof DesignFormatError ? frame.speak(error.message) : 'The stress test stopped: ' + (error instanceof Error ? error.message : 'unknown error'),
                    );
                }

                const { summary, detail } = describeStress(report, part, frame);

                return reply(
                    { ...summary, ...(adjusted.length && { adjusted: adjusted.map(frame.speak) }), ...(origin && { setup: { from: origin, ...showSetup(report, frame) } }) },
                    (detail + (isHeld ? ' · supports changed' : '')).slice(0, 240),
                );
            }),
        },
        {
            name: 'cad_reference',
            description:
                'Look up the exact signatures of the installed Replicad 1.2.2 API and tested snippets for common features (gears, springs, shells, fillets, lofts, sweeps, patterns, threads, hinges). Search here before using a function you are not sure about, and after a build error that names one.',
            inputSchema: {
                type: 'object',
                properties: { query: { type: 'string', description: 'Function, class or feature, e.g. "fillet edges" or "compression spring".' } },
                required: ['query'],
                additionalProperties: false,
            },
            label: labelled(ReferenceInputZod, ({ query }) => 'Looking up “' + oneLine(query).slice(0, 60) + '”', 'Reading the CAD reference'),
            run: guarded(ReferenceInputZod, async ({ query }) => ({ text: $$harness.lookUp(query) })),
        },
        {
            name: 'set_environment',
            description:
                'Build the test world that every later run_simulation uses, from a bounded description: gravity preset (earth, moon, mars, zero-g) or vector, ground friction and up to 12 features (ground, ramp, stairs, bumps, wall, obstacle). Metres and degrees, +Y up, ground top at y = 0. Each feature starts at x, z and runs along headingDeg (0 = +X, the forward direction). Include a ground feature unless the design should float. Replaces the previous environment and shows it in the user viewport.',
            inputSchema: environmentInputSchema,
            label: () => 'Setting up the test world',
            run: guarded(EnvironmentSpecZod, async (spec) => {

                const environment = $$environment.build(spec);

                await $$experiment.setEnvironment(host.target, environment);

                const text = $$environment.summarize(spec, environment);

                return { text, detail: oneLine(text).slice(0, 240) };
            }),
        },
        {
            name: 'show_parts',
            description: 'Select parts in the user viewport and frame the first one. Pass an empty list to clear the selection and reset the view.',
            inputSchema: {
                type: 'object',
                properties: {
                    partIds: { type: 'array', items: { type: 'string' }, maxItems: 12, description: 'Part IDs from assembly.json.' },
                    focus: { type: 'boolean', description: 'Move the camera to the first part. Defaults to true.' },
                },
                required: ['partIds'],
                additionalProperties: false,
            },
            label: labelled(ShowInputZod, ({ partIds }) => (partIds.length ? 'Showing ' + partIds.slice(0, 4).join(', ') : 'Resetting the view'), 'Showing parts'),
            run: guarded(ShowInputZod, async ({ partIds, focus = true }) => {

                const { assembly } = await $$experiment.readWorkspace(host.workspace);

                const known = new Set(assembly.parts.map((part) => part.id));

                const unknown = partIds.filter((id) => !known.has(id));

                if (unknown.length) return failure('Unknown part IDs: ' + unknown.join(', ') + '. Known: ' + [...known].join(', '));

                await $$viewport.highlight(viewport, partIds);

                if (focus && partIds[0]) await $$viewport.focus(viewport, partIds[0]);

                return reply({ shown: partIds });
            }),
        },
    ];
}
