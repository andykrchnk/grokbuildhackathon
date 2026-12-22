import { setImmediate } from 'node:timers/promises';

import {
    NotImplementedError,
    DesignFormatError,
    SimulationResultZod,
    meshMiddle,
    placePoint,
    testUnits,
    type CompiledDesign,
    type SimulationResult,
    type SimulationFrame,
    DesignPreviewZod,
    type Environment,
    type DesignPreview,
    type Experiment,
    type EvaluationResult,
    type Iteration,
    type SimulationConfig,
    type DesignSource,
    type Metrics,
    type TestPlan,
    type Quaternion,
    type Vector3,
} from '@repo/types';
import { $$cad, $$cadExport, $$cadReference, $$measure, $$render, type DesignInspection } from '@repo/cad';
import { $$world, type WorldConfig } from '@repo/physics';
import { $$evaluation, $$metrics } from '@repo/evaluation';

import { fourBarProblems, plan, validateVehicle } from './requirements.ts';
import { $$experiment, type Workspace } from './experiment.ts';

// Only serializable inputs cross this boundary. Never import design files into the host.
export interface DesignSandbox {
    prewarm?(signal: AbortSignal): void;
    compile(source: DesignSource, signal?: AbortSignal): Promise<CompiledDesign>;
    /** Builds the source and returns one STEP assembly in millimetres. */
    exportStep?(source: DesignSource, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}
export interface EngineeringRuntime {
    sandbox: DesignSandbox;
    physics: WorldConfig['runtime'];
    evaluation: typeof $$evaluation;
}
export interface HarnessContext extends Workspace {
    runtime: EngineeringRuntime | null;
}
export type ExportFormat = 'step' | 'stl';
/** A downloadable file of the current design. */
export interface DesignExport {
    filename: string;
    mediaType: string;
    bytes: Uint8Array<ArrayBuffer>;
}
function createSandbox(): DesignSandbox {

    const runtime = $$cad.initialize();

    return {
        prewarm: runtime.prewarm,
        compile: (source, signal) => $$cad.compileDesign(runtime, source, signal),
        exportStep: (source, signal) => $$cadExport.toSTEP(runtime, source, signal),
    };
}

async function build(context: HarnessContext, sandbox = context.runtime?.sandbox): Promise<CompiledDesign> {

    if (!sandbox) throw new NotImplementedError('Design build');

    return sandbox.compile(await $$experiment.readSource(context));
}

async function inspect(context: HarnessContext, sandbox = context.runtime?.sandbox): Promise<DesignInspection> {

    return $$cad.inspectDesign(await build(context, sandbox));
}

/** Inspects an already compiled draft; the harness rejects drafts with warnings. */
function inspectDraft(design: CompiledDesign): DesignInspection {

    return $$cad.inspectDesign(design);
}

/** Evenly spaced moments of a simulation, first and last included: enough to follow a motion in one picture. */
function poses({ frames }: SimulationResult, count = 8, last = frames.length - 1) {

    const end = Math.max(1, Math.min(frames.length - 1, Math.round(last)));

    return Array.from({ length: count }, (_, i) => frames[Math.round((i * end) / (count - 1))].transforms);
}

export class StalePreviewError extends Error {}

async function simulate(context: HarnessContext, config: SimulationConfig, source: { sandbox?: DesignSandbox } | { revision: string } = {}): Promise<SimulationResult> {

    const { environment } = await $$experiment.get(context);

    const design = 'revision' in source ? await savedDesign(context, source.revision) : await build(context, source.sandbox);

    return runPhysics(context, design, environment, config);
}

// Poses one result may hold: a longer run of a larger design keeps every second or fourth one.
const POSES = 60_000;

const MAX_POSES = 120_000;

const LONGEST_FRAME = 1 / 30;

/** Same simulated time with fewer frames. The solver keeps its own fine step, so the motion stays the same. */
function fitFrames(config: SimulationConfig, parts: number): SimulationConfig {

    let { timeStep, steps } = config;

    while ((steps + 1) * parts > POSES && timeStep * 2 <= LONGEST_FRAME * 1.001) {

        timeStep *= 2;
        steps = Math.ceil(steps / 2);
    }

    return { ...config, timeStep, steps };
}

async function runPhysics(
    context: HarnessContext,
    design: CompiledDesign,
    environment: Environment,
    requested: SimulationConfig,
    onFrame?: (frame: SimulationFrame) => Promise<void>,
) {

    const config = fitFrames(requested, design.parts.length);

    if (config.trackPartId && !design.parts.some((p) => p.id === config.trackPartId)) throw new DesignFormatError('Missing tracked part ' + config.trackPartId);

    if (config.steps > 12000 || config.steps * config.timeStep > 120 || (config.steps + 1) * design.parts.length > MAX_POSES || design.joints.length > 256)
        throw new DesignFormatError('This simulation is too large. Simulate a shorter time or use fewer parts.');

    const runtime = context.runtime?.physics ?? (await $$world.initialize());

    const world = $$world.create({ runtime, environment, design, config });

    try {

        // Ten simulated seconds take about one real second. Pausing between batches keeps
        // every other request on this thread moving meanwhile.
        return SimulationResultZod.parse(await $$world.stream(world, onFrame ?? (() => setImmediate())));
    } finally {

        $$world.dispose(world);
    }
}

export interface Probe {
    /** Simulated time; frozen tests set it when no part is named. */
    seconds?: number;
    /** Measures this part's sweep, travel and size along axis, driven by driver. */
    part?: string;
    axis?: TestPlan['axis'];
    driver?: string | null;
}
export interface PartMotion {
    part: string;
    movedMm: number;
    peakTravelMm: number;
    finalRotationDeg: number;
    peakRotationDeg: number;
    finalPositionMm: { x: number; y: number; z: number };
}
export interface ProbeResult {
    simulation: SimulationResult;
    metrics: Metrics;
    motion: PartMotion[];
    evaluation?: EvaluationResult;
    tests?: TestPlan;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** The turn that leads from one rotation to the next, as an axis scaled by its angle in radians. */
function turnBetween(a: Quaternion, b: Quaternion): Vector3 {

    const w = b.w * a.w + b.x * a.x + b.y * a.y + b.z * a.z;

    // Both signs of a quaternion are the same rotation; this picks the shorter way.
    const sign = w < 0 ? -1 : 1;

    const x = sign * (b.x * a.w - b.w * a.x - b.y * a.z + b.z * a.y);

    const y = sign * (b.y * a.w - b.w * a.y - b.z * a.x + b.x * a.z);

    const z = sign * (b.z * a.w - b.w * a.z - b.x * a.y + b.y * a.x);

    const sine = Math.hypot(x, y, z);

    const scale = sine > 1e-12 ? (2 * Math.atan2(sine, Math.abs(w))) / sine : 0;

    return { x: x * scale, y: y * scale, z: z * scale };
}

function summarizeMotion(design: CompiledDesign, { frames }: SimulationResult): PartMotion[] {

    const first = frames[0];

    return design.parts
        .filter((part) => part.motion !== 'fixed' && first.transforms[part.id])
        .map(({ id, mesh }) => {

            // A part drawn in place has its origin elsewhere, where turning on the spot looks like travel.
            const middle = meshMiddle(mesh);

            const start = placePoint(first.transforms[id], middle);

            const turned = { x: 0, y: 0, z: 0 };

            let previous = first.transforms[id],
                end = start,
                peakTravel = 0,
                peakRotation = 0;

            const offset = (p: Vector3) => Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z);

            const degrees = () => (Math.hypot(turned.x, turned.y, turned.z) * 180) / Math.PI;

            for (const frame of frames) {

                const pose = frame.transforms[id];

                if (!pose) continue;

                // Adding up the small turns between frames counts whole revolutions too.
                const step = turnBetween(previous.rotation, pose.rotation);

                turned.x += step.x;
                turned.y += step.y;
                turned.z += step.z;
                previous = pose;
                end = placePoint(pose, middle);
                peakTravel = Math.max(peakTravel, offset(end));
                peakRotation = Math.max(peakRotation, degrees());
            }

            return {
                part: id,
                movedMm: round(offset(end) * 1000),
                peakTravelMm: round(peakTravel * 1000),
                finalRotationDeg: round(degrees()),
                peakRotationDeg: round(peakRotation),
                finalPositionMm: { x: round(end.x * 1000), y: round(end.y * 1000), z: round(end.z * 1000) },
            };
        });
}

/**
 * Simulates a compiled draft without saving an iteration, so an agent can test
 * a change before it finishes. Frozen tests are measured and judged when the
 * caller does not ask about another part.
 */
async function probe(context: HarnessContext, design: CompiledDesign, input: Probe = {}): Promise<ProbeResult> {

    const { environment, tests, task, objectives } = await $$experiment.get(context);

    const official = Boolean(tests && !input.part && input.seconds === undefined);

    const seconds = Math.min(15, Math.max(0.5, input.seconds ?? tests?.seconds ?? 5));

    // A probe asks for every metric; measure() reports only those its checks name.
    const everything = (Object.keys(testUnits) as TestPlan['checks'][number]['metric'][]).map((metric) => ({ metric, operator: 'atLeast' as const, target: 0 }));

    const measured: TestPlan | undefined = input.part
        ? { seconds, part: input.part, axis: input.axis ?? 'z', driver: input.driver ?? null, checks: everything, unsupported: [] }
        : official
          ? tests
          : undefined;

    const config: SimulationConfig =
        official && task.simulation ? task.simulation : { timeStep: 1 / 120, steps: Math.round(seconds * 120), trackPartId: input.part ?? task.simulation?.trackPartId };

    const simulation = await runPhysics(context, design, environment, config);

    if (measured) simulation.frames[simulation.frames.length - 1].measurements.push(...$$metrics.measure(design, simulation, measured));

    const evaluation = official && objectives.length ? $$evaluation.evaluate(simulation, objectives) : undefined;

    return { simulation, metrics: $$metrics.calculate(simulation), motion: summarizeMotion(design, simulation), evaluation, tests: official ? tests : undefined };
}

async function savedDesign(context: Workspace, revision: string): Promise<CompiledDesign> {

    const preview = await $$experiment.preview(context);

    if (preview.revision !== revision || !preview.joints) throw new StalePreviewError('Design changed. Reload the model.');

    return { assembly: preview.assembly, joints: preview.joints, parts: preview.parts.map((part) => ({ ...part, colliders: [{ type: 'mesh', mesh: part.mesh }] })) };
}

// The trusted harness loads criteria from the experiment, never from CLI arguments.
async function evaluate(context: HarnessContext, iterationId: string): Promise<EvaluationResult> {

    const experiment = await $$experiment.get(context);

    return $$evaluation.evaluate(await $$experiment.replay(context, iterationId), experiment.objectives);
}

type Candidate = { source: DesignSource; design: CompiledDesign; live?: Optimization['live'] };
async function runIteration(context: HarnessContext, config: SimulationConfig, input?: DesignSandbox | Candidate): Promise<Iteration> {

    const { task, objectives, environment, tests } = await $$experiment.get(context);

    if (!objectives.length) throw new DesignFormatError('Set measurable objectives before running an iteration.');

    const sandbox = input && 'compile' in input ? input : context.runtime?.sandbox;

    const candidate = input && 'design' in input ? input : undefined;

    const source = candidate?.source ?? (await $$experiment.readSource(context));

    const design = candidate?.design ?? (await sandbox?.compile(source));

    if (!design) throw new NotImplementedError('Design build');

    const settings = fitFrames(task.simulation ?? config, design.parts.length);

    if (!tests && settings.trackPartId === 'chassis') validateVehicle(design);

    const id = crypto.randomUUID();

    const event = () => ({ iterationId: id, experimentId: context.experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

    context.emit?.({ ...event(), type: 'simulation.started' });

    const onFrame = candidate?.live?.(DesignPreviewZod.parse(design), settings);

    const simulation = await runPhysics(context, design, environment, settings, onFrame);

    if (tests) simulation.frames[simulation.frames.length - 1].measurements.push(...$$metrics.measure(design, simulation, tests));
    context.emit?.({ ...event(), type: 'simulation.completed', frameCount: simulation.frames.length });

    const evaluation = $$evaluation.evaluate(simulation, objectives);

    context.emit?.({ ...event(), type: 'evaluation.completed', result: evaluation });

    return $$experiment.saveIteration(context, {
        iteration: { id, experimentId: context.experimentId, createdAt: new Date().toISOString(), evaluation },
        source,
        design,
        simulation,
    });
}

export interface Optimization {
    live?: (model: DesignPreview, config: SimulationConfig) => (frame: SimulationFrame) => Promise<void>;
    signal: AbortSignal;
    compile: DesignSandbox['compile'];
    repairContact?: (path: string, feedback: string, failed: Iteration) => Promise<void>;
    edit: (path: string, feedback: string, history: Iteration[], failed?: Iteration) => Promise<void>;
    preview: (model: DesignPreview) => void;
    progress: (message: string, iteration?: Iteration) => void;
}

async function design(context: HarnessContext, options: Optimization) {

    const { task, objectives } = await $$experiment.get(context);

    const compile: DesignSandbox['compile'] = async (source, signal) => {

        const candidate = await options.compile(source, signal);

        const { warnings } = $$cad.inspectDesign(candidate);

        warnings.push(...fourBarProblems(candidate, task.requirements));

        if (warnings.length) throw new DesignFormatError(warnings.slice(0, 8).join(' '));

        return candidate;
    };

    if (task.simulation && objectives.length) return optimize(context, { ...options, compile });

    const history = await $$experiment.getIterations(context);

    return $$experiment.edit(
        context,
        (path) => options.edit(path, '', history),
        options.signal,
        compile,
        options.preview,
        undefined,
        async (path, reason) => {

            options.progress('Repairing assembly: ' + reason);
            await options.edit(path, '\nYour last draft is in the workspace. Read it and repair these validation errors: ' + reason, history);
        },
    );
}

async function optimize(context: HarnessContext, options: Optimization) {

    const { task, objectives, tests } = await $$experiment.get(context);

    const config = task.simulation;

    if (!config || !objectives.length) throw new DesignFormatError('Missing test definition.');

    const history = await $$experiment.getIterations(context);

    const previous = history.length
        ? await $$experiment
              .preview(context)
              .then((p) => p.iterationId)
              .catch((error: unknown) => {

                  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
                  throw error;
              })
        : undefined;

    let best = history.find((item) => item.id === previous);

    let failed = best && !best.evaluation.passed ? best : undefined;

    let feedback = failed && !failed.evaluation.passed ? '\nSaved design failed: ' + failed.evaluation.failures.map((f) => f.reason).join('; ') : '';

    let evaluatedAny = false;

    let triedClearance = false;

    async function diagnostics() {

        if (!failed || !tests?.driver) return '';

        let { contactPairs } = await $$experiment.replay(context, failed.id);

        // Old snapshots only counted contacts. Recover names from the saved geometry.
        if (!contactPairs && failed.id === previous && failed.evaluation.metrics.some((m) => m.metric === 'contacts' && m.value > 0)) {

            const saved = await $$experiment.preview(context);

            if (saved.revision && saved.iterationId === failed.id && task.simulation)
                contactPairs = (await simulate(context, task.simulation, { revision: saved.revision })).contactPairs;
        }

        if (!contactPairs?.length) return '';

        return (
            '\nRapier detected contact between ' +
            contactPairs.map((pair) => pair.join(' and ')).join(', ') +
            '. For a stalled linkage, check axial clearances at these parts first. A pin protruding into a different layer can block the mechanism. Try a minimal edit to remove interference before redesigning. Keep the existing assembly if only geometry needs to change. Apply the edit promptly.'
        );
    }

    const brief = testBrief(config, objectives, tests);

    options.progress('Checks for this design · ' + brief.summary);

    for (let attempt = 1; attempt <= 3; attempt++) {

        options.signal.throwIfAborted();
        options.progress('Attempt ' + attempt + ' of 3 · ' + brief.summary);

        let evaluated = false;

        try {

            await $$experiment.edit(
                context,
                async (path) => {

                    const contact = await diagnostics();

                    const instructions = brief.instructions + feedback + contact;

                    if (options.repairContact && !triedClearance && contact && failed && failed.id === best?.id) {

                        triedClearance = true;
                        options.progress('Checking clearance between contacting parts…');

                        return options.repairContact(path, instructions, failed);
                    }

                    return options.edit(path, instructions, history.slice(-3), failed);
                },
                options.signal,
                options.compile,
                options.preview,
                async (source, design) => {

                    const iteration = await runIteration(context, config, { source, design, live: options.live });

                    evaluated = true;
                    history.push(iteration);

                    const publish = !best || iteration.evaluation.passed || $$evaluation.compareIterations(best, iteration, objectives).outcome === 'improved';

                    if (publish) best = iteration;

                    const result = iteration.evaluation;

                    failed = result.passed ? undefined : iteration;

                    feedback =
                        '\nLast test: ' +
                        (result.passed ? 'Passed' : result.failures.map((f) => f.reason).join('; ')) +
                        (publish ? '' : ' The workspace retains the better previous design.') +
                        ' Revise the design to meet all targets.';

                    const values = objectives
                        .map((o) => result.metrics.find((m) => m.metric === o.metric))
                        .map((m) => (m ? m.metric + ' ' + m.value.toFixed(3) + ' ' + m.unit : 'missing'))
                        .join(' · ');

                    options.progress(
                        'Iteration ' +
                            history.length +
                            ' · ' +
                            (result.passed ? (tests?.unsupported.length ? 'Measured checks passed, other requirements unverified' : 'Passed') : 'Failed') +
                            ' · ' +
                            values,
                        iteration,
                    );

                    return { id: iteration.id, publish };
                },
                async (path, reason) => {

                    if (attempt >= 3) throw new DesignFormatError(reason);
                    attempt++;
                    options.progress('Attempt ' + attempt + ' of 3 · Repairing assembly · ' + reason);
                    await options.edit(path, brief.instructions + ' Read the current draft and fix the validation failure: ' + reason, history.slice(-3));
                },
            );

            evaluatedAny ||= evaluated;

            if (best?.evaluation.passed || (!evaluated && !evaluatedAny)) break;
        } catch (error) {

            if (!(error instanceof DesignFormatError || error instanceof NotImplementedError) || options.signal.aborted) throw error;
            feedback = '\nRevise the design. Validation failed: ' + error.message;
            options.progress(feedback.trim());

            if (attempt === 3 && !evaluatedAny) throw error;
        }
    }

    options.signal.throwIfAborted();

    if (evaluatedAny && !best?.evaluation.passed) options.progress('Attempt limit reached. Best design still fails the test.');

    return evaluatedAny;
}

function testBrief(config: SimulationConfig, objectives: Experiment['objectives'], tests?: Experiment['tests']) {

    const summary =
        objectives.map((o) => o.metric + ' ' + (o.operator === 'atLeast' ? '≥' : '≤') + o.target + ' ' + o.unit).join(', ') + ' in ' + config.steps * config.timeStep + ' s';

    const instructions =
        'Frozen test: ' +
        summary +
        '. Tracked part id: ' +
        config.trackPartId +
        '. ' +
        (tests
            ? 'Measurement axis ' +
              tests.axis +
              '. ' +
              (tests.driver ? 'Motorized input part ID ' + tests.driver + '. Each full input revolution must move the output back and forth. ' : '') +
              'Use the exact measured IDs. Include finished product geometry and physical connections. '
            : config.trackPartId === 'chassis'
              ? 'Ground Y=0 supplied. Forward +X, up +Y. Use dynamic chassis and motorized wheels, centers at axle anchors. Use identity rotations and cylinders centered about local Z. For axis +Z and chassis A, negative wheel B angular velocity drives forward. Place tire bottoms at Y=0.001 m. Connect all parts. No extra ground.'
              : '');

    return { summary, instructions };
}

// Safe ASCII for a download name: letters, digits and single dashes.
function exportName(name: string, format: ExportFormat) {

    const slug = name
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64)
        .replace(/-+$/, '')
        .toLowerCase();

    return (slug || 'design') + '.' + format;
}

/**
 * STL is the saved preview the viewport shows; STEP rebuilds the saved source in the CAD sandbox.
 * With an `iterationId` both come from that iteration instead of the current design.
 */
async function exportDesign(
    { iterationId, ...context }: HarnessContext & { iterationId?: string },
    format: ExportFormat,
    sandbox?: DesignSandbox,
    signal?: AbortSignal,
): Promise<DesignExport> {

    if (format === 'stl') {

        const { assembly, parts } = await $$experiment.preview(context, iterationId);

        return { filename: exportName(assembly.name, format), mediaType: 'model/stl', bytes: $$cadExport.toSTL(parts) };
    }

    if (format !== 'step') throw new DesignFormatError('Export as stl or step.');

    const source = await $$experiment.readSource(context, iterationId);

    const target = sandbox?.exportStep ? sandbox : createSandbox();

    if (!target.exportStep) throw new NotImplementedError('STEP export');

    return { filename: exportName(source.assembly.name, format), mediaType: 'model/step', bytes: await target.exportStep(source, signal) };
}

export const $$harness = {
    design,
    plan,
    optimize,
    createSandbox,
    build,
    inspect,
    inspectDraft,
    simulate,
    probe,
    poses,
    evaluate,
    runIteration,
    exportDesign,
    render: $$render.toPNG,
    distance: $$measure.between,
    clearances: $$measure.clearances,
    lookUp: $$cadReference.search,
} as const;
