import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import { open, mkdir, mkdtemp, link, rename, rm, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

import {
    DesignFormatError,
    TestPlanZod,
    SketchPartZod,
    type SketchPart,
    testUnits,
    type TestPlan,
    SimulationResultZod,
    DesignPreviewZod,
    type DesignPreview,
    type DesignSource,
    type CompiledDesign,
    IterationSnapshotZod,
    type IterationSnapshot,
    ExperimentZod,
    IdentifierZod,
    IterationZod,
    type ExperimentInput,
    type Experiment,
    type ExperimentEvent,
    type Iteration,
} from '@repo/types';
import { $$cad } from '@repo/cad';

const files = ['design.ts', 'assembly.json'] as const;

const IterationMetadataZod = IterationZod.omit({ evaluation: true });

export interface ExperimentStore {
    root: string;
    emit?: (event: ExperimentEvent) => void;
}
export interface Workspace extends ExperimentStore {
    experimentId: string;
}

function directory({ root, experimentId }: Workspace) {

    if (!isAbsolute(root)) throw new Error('An absolute experiments root is required');

    return join(root, IdentifierZod.parse(experimentId));
}

async function ensureDirectory(path: string) {

    if (!(await lstat(path)).isDirectory()) throw new Error('Expected an experiment directory');
}

async function readJson(path: string): Promise<unknown> {

    if (!(await lstat(path)).isFile()) throw new Error('Expected a regular metadata file');

    return JSON.parse(await readFile(path, 'utf8'));
}

async function create(workspace: Workspace, input: ExperimentInput): Promise<Experiment> {

    const dir = directory(workspace);

    const experiment = ExperimentZod.parse({ ...input, id: workspace.experimentId });

    await mkdir(workspace.root, { recursive: true });
    // Exclusive creation prevents a retry from overwriting an existing experiment.
    await mkdir(dir);
    await mkdir(join(dir, 'workspace'));
    await mkdir(join(dir, 'iterations'));

    for (const name of ['task', 'environment', 'objectives'] as const) {

        await writeFile(join(dir, name + '.json'), JSON.stringify(experiment[name], null, 2), { flag: 'wx', mode: 0o444 });
    }

    for (const name of files) {

        await writeFile(join(dir, 'workspace', name), name === 'assembly.json' ? 'null\n' : '', { flag: 'wx' });
    }

    workspace.emit?.({ type: 'experiment.created', eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), experimentId: experiment.id });

    return experiment;
}

export class ReviewError extends Error {}

async function freeze(workspace: Workspace, tests: TestPlan) {

    await freezeFile(workspace, 'tests.json', TestPlanZod.parse(tests));
}

async function freezeTerrain(workspace: Workspace, input: ExperimentInput) {

    await freezeFile(workspace, 'terrain.json', ExperimentZod.parse({ ...input, id: workspace.experimentId }));
}

async function freezeFile(workspace: Workspace, file: string, value: unknown) {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const stage = join(dir, '.tests-' + crypto.randomUUID());

    await writeFile(stage, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o444 });

    try {

        // Atomic and exclusive even if two planners finish together.
        await link(stage, join(dir, file));
    } finally {

        await rm(stage, { force: true });
    }
}

async function get(workspace: Workspace): Promise<Experiment> {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    if ((await readdir(dir)).includes('terrain.json')) return ExperimentZod.parse(await readJson(join(dir, 'terrain.json')));

    const experiment = ExperimentZod.parse({
        id: workspace.experimentId,
        task: await readJson(join(dir, 'task.json')),
        environment: await readJson(join(dir, 'environment.json')),
        objectives: await readJson(join(dir, 'objectives.json')),
    });

    if (experiment.task.simulation || experiment.objectives.length || !(await readdir(dir)).includes('tests.json')) return experiment;

    const tests = TestPlanZod.parse(await readJson(join(dir, 'tests.json')));

    experiment.tests = tests;

    if (tests.checks.length) {

        experiment.task.simulation = { timeStep: 1 / 120, steps: Math.round(tests.seconds * 120), trackPartId: tests.part };
        experiment.objectives = tests.checks.map((check, index) => ({ ...check, id: 'test-' + index, unit: testUnits[check.metric] }));
    }

    return ExperimentZod.parse(experiment);
}

async function list(store: ExperimentStore): Promise<Experiment[]> {

    if (!isAbsolute(store.root)) throw new Error('An absolute experiments root is required');

    const entries = await readdir(store.root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return [];
        throw error;
    });

    return Promise.all(entries.filter((entry) => entry.isDirectory() && IdentifierZod.safeParse(entry.name).success).map((entry) => get({ ...store, experimentId: entry.name })));
}

async function historyDirectory(workspace: Workspace) {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const history = join(dir, 'iterations');

    await ensureDirectory(history);

    return history;
}

// Only the trusted orchestrator can publish. Never re-read mutable workspace
// source after a run: archive the exact strings submitted to the sandbox.
async function saveIteration(workspace: Workspace, input: IterationSnapshot): Promise<Iteration> {

    const { iteration, source, design, simulation } = IterationSnapshotZod.parse(input);

    $$cad.validateSource(source);

    const { evaluation, ...metadata } = iteration;

    if (metadata.experimentId !== workspace.experimentId) throw new Error('Iteration identity mismatch');

    const history = await historyDirectory(workspace);

    const staging = await mkdtemp(join(directory(workspace), '.iteration-'));

    try {

        await mkdir(join(staging, 'source'));
        await mkdir(join(staging, 'artifacts'));

        const options = { flag: 'wx', mode: 0o444 };

        await writeFile(join(staging, 'source/design.ts'), source.design, options);
        await writeFile(join(staging, 'source/assembly.json'), JSON.stringify(source.assembly, null, 2), options);

        for (const [name, value] of Object.entries({ iteration: metadata, assembly: design, simulation, evaluation })) {

            await writeFile(join(staging, name + '.json'), JSON.stringify(value), options);
        }

        // Same filesystem: rename publishes all files at once and cannot replace a non-empty snapshot.
        await rename(staging, join(history, metadata.id));
    } catch (error) {

        await rm(staging, { recursive: true, force: true });
        throw error;
    }

    workspace.emit?.({
        type: 'iteration.created',
        eventId: crypto.randomUUID(),
        experimentId: metadata.experimentId,
        iterationId: metadata.id,
        timestamp: new Date().toISOString(),
    });

    return iteration;
}

async function getIterations(workspace: Workspace): Promise<Iteration[]> {

    const history = await historyDirectory(workspace);

    const entries = await readdir(history, { withFileTypes: true });

    const results: Iteration[] = [];

    for (const entry of entries) {

        if (!entry.isDirectory()) continue;

        const id = IdentifierZod.parse(entry.name);

        const snapshot = join(history, id);

        const metadata = await readJson(join(snapshot, 'iteration.json'));

        const iteration = IterationMetadataZod.parse(metadata);

        if (iteration.experimentId !== workspace.experimentId || iteration.id !== id) throw new Error('Iteration identity mismatch');
        results.push(IterationZod.parse({ ...iteration, evaluation: await readJson(join(snapshot, 'evaluation.json')) }));
    }

    return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function readFileText(dir: string, name: string) {

    const path = join(dir, name);

    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try {

        const stat = await handle.stat();

        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2_000_000) throw new DesignFormatError('Invalid design source');

        return await handle.readFile('utf8');
    } finally {

        await handle.close();
    }
}

// Read only bounded, single-link preview files in the disposable workspace.
async function sketches(dir: string): Promise<SketchPart[]> {

    await ensureDirectory(dir);

    const names = (await readdir(dir)).filter((n) => /^preview-([1-9]|1[0-2])\.json$/.test(n)).sort((a, b) => a.length - b.length || a.localeCompare(b));

    const parts: SketchPart[] = [];

    for (const name of names) {

        try {

            const text = await readFileText(dir, name);

            if (text.length > 16384) continue;

            const parsed = SketchPartZod.safeParse(JSON.parse(text));

            if (parsed.success) parts.push(parsed.data);
        } catch (error) {

            if (
                error instanceof SyntaxError ||
                error instanceof DesignFormatError ||
                (error instanceof Error && 'code' in error && ['ENOENT', 'ELOOP'].includes(String(error.code)))
            )
                continue;
            throw error;
        }
    }

    return parts;
}

async function readPair(dir: string) {

    await ensureDirectory(dir);

    return { design: await readFileText(dir, 'design.ts'), json: await readFileText(dir, 'assembly.json') };
}

type SourcePair = Awaited<ReturnType<typeof readPair>>;
function parseFiles({ design, json }: SourcePair) {

    let assembly: unknown;

    try {

        assembly = JSON.parse(json);
    } catch {

        throw new DesignFormatError('assembly.json: expected valid JSON');
    }

    return $$cad.validateSource({ design, assembly });
}

async function readDraft(path: string) {

    return parseFiles(await readPair(path));
}

async function readSource(workspace: Workspace) {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const path = join(dir, 'workspace');

    return readDraft(path);
}

async function iterationFile(workspace: Workspace, id: string, file: 'assembly.json' | 'simulation.json') {

    const dir = join(await historyDirectory(workspace), IdentifierZod.parse(id));

    await ensureDirectory(dir);

    return readJson(join(dir, file));
}

async function replay(workspace: Workspace, id: string) {

    return SimulationResultZod.parse(await iterationFile(workspace, id, 'simulation.json'));
}

async function preview(workspace: Workspace, iterationId?: string) {

    if (iterationId) {

        const model = DesignPreviewZod.parse(await iterationFile(workspace, iterationId, 'assembly.json'));

        return { ...model, iterationId };
    }

    const dir = directory(workspace);

    await ensureDirectory(dir);

    return DesignPreviewZod.parse(await readJson(join(dir, 'preview.json')));
}

type Compile = (source: DesignSource) => Promise<CompiledDesign>;
function same(a: SourcePair, b: SourcePair) {

    return a.design === b.design && a.json === b.json;
}

// One build at a time. Sample both files together so atomic renames and rapid edits
// coalesce, and a half-written pair never replaces the most recent good preview.
async function monitor(
    dir: string,
    original: SourcePair,
    compile: Compile,
    onPreview: (model: DesignPreview) => void,
    signal: AbortSignal,
    onCandidate?: (design: CompiledDesign) => void,
) {

    let previous = original;

    let attempted = original;

    let valid: { pair: SourcePair; design: CompiledDesign } | undefined;

    while (!signal.aborted) {

        try {

            await delay(200, undefined, { signal });

            const pair = await readPair(dir);

            if (!same(previous, pair)) {

                previous = pair;
                continue;
            }

            if (same(attempted, pair)) continue;
            attempted = pair;

            const source = parseFiles(pair);

            const design = await compile(source);

            const model = DesignPreviewZod.parse(design);

            if (!same(pair, await readPair(dir))) continue;
            valid = { pair, design };

            if (!signal.aborted) {

                if (onCandidate) onCandidate(design);
                else onPreview(model);
            }
        } catch (error) {

            if (signal.aborted) break;

            // Incomplete or unbuildable drafts are normal. Final validation reports errors.
            if (error instanceof DesignFormatError || (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ELOOP'))) continue;
            throw error;
        }
    }

    return valid;
}

// Start a blank first draft while independent criteria are being planned.
// Only this handle owns the disposable directory. Failed planning never publishes it.
async function startDraft(workspace: Workspace, run: (path: string) => Promise<void>) {

    await ensureDirectory(directory(workspace));

    const original = await readPair(join(directory(workspace), 'workspace'));

    if (original.design.trim() || original.json.trim() !== 'null') return;

    const path = await mkdtemp(join(tmpdir(), 'engineering-'));

    const done = (async () => {

        await writeFile(join(path, 'design.ts'), original.design, { flag: 'wx' });
        await writeFile(join(path, 'assembly.json'), original.json, { flag: 'wx' });
        await run(path);
    })().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
    );

    return {
        path,
        original,
        done,
        async dispose() {

            await done;
            await rm(path, { recursive: true, force: true });
        },
    };
}

export type InitialDraft = NonNullable<Awaited<ReturnType<typeof startDraft>>>;

// Providers work on a disposable copy. Only the two source files can come back.
async function edit(
    workspace: Workspace,
    run: (path: string) => Promise<void>,
    signal: AbortSignal,
    compile?: Compile,
    onPreview?: (model: DesignPreview) => void,
    review?: (source: DesignSource, design: CompiledDesign) => Promise<{ id: string; publish: boolean }>,
    repair?: (path: string, reason: string) => Promise<void>,
    early?: { draft?: InitialDraft; simulate?: (design: CompiledDesign) => void },
) {

    const dir = directory(workspace);

    const source = join(dir, 'workspace');

    await ensureDirectory(dir);
    await ensureDirectory(source);

    // Only migrate an empty legacy placeholder. Never interpret old TypeScript as JSON.
    const entries = await readdir(source);

    if (!entries.includes('assembly.json') && entries.includes('assembly.ts')) {

        if ((await readFileText(source, 'assembly.ts')).trim()) throw new DesignFormatError('Convert the existing assembly.ts to assembly.json before editing');
        await writeFile(join(source, 'assembly.json'), 'null\n', { flag: 'wx' });
    }

    const draft = early?.draft;

    const scratch = draft?.path ?? (await mkdtemp(join(tmpdir(), 'engineering-')));

    try {

        const original = await readPair(source);

        if (draft && !same(original, draft.original)) throw new Error('Source changed during planning');

        if (!draft) {

            await writeFile(join(scratch, 'design.ts'), original.design, { flag: 'wx' });
            await writeFile(join(scratch, 'assembly.json'), original.json, { flag: 'wx' });
        }

        signal.throwIfAborted();

        const stop = new AbortController();

        const watching = compile && onPreview ? monitor(scratch, original, compile, onPreview, AbortSignal.any([signal, stop.signal]), early?.simulate) : undefined;

        // Observe errors immediately, even when the provider stays active for minutes.
        const watched = watching?.catch((error: unknown) => ({ error }));

        try {

            if (draft) {

                const result = await draft.done;

                if (!result.ok) throw result.error;
            } else await run(scratch);
        } finally {

            stop.abort();
            await watched;
        }

        signal.throwIfAborted();

        const last = await watched;

        if (last && 'error' in last) throw last.error;

        let pair = await readPair(scratch);

        if (same(original, pair)) return false;

        let input: DesignSource;

        let design: CompiledDesign | undefined;

        for (let attempt = 1; ; attempt++) {

            signal.throwIfAborted();

            try {

                input = parseFiles(pair);
                design = last && same(last.pair, pair) ? last.design : await compile?.(input);
                break;
            } catch (error) {

                if (!repair || !(error instanceof DesignFormatError) || attempt >= 3 || signal.aborted) throw error;
                await repair(scratch, error.message);
                signal.throwIfAborted();

                const revised = await readPair(scratch);

                if (same(revised, pair)) throw error;
                pair = revised;
            }
        }

        const stage = await mkdtemp(join(dir, '.edit-'));

        try {

            await writeFile(join(stage, 'design.ts'), input.design, { flag: 'wx' });
            await writeFile(join(stage, 'assembly.json'), pair.json, { flag: 'wx' });

            if (design) {

                const model = DesignPreviewZod.parse(design);

                let decision;

                try {

                    decision = await review?.(input, design);
                } catch (error) {

                    if (!(error instanceof ReviewError)) throw error;
                    // Keep the compiled source pair for recovery without publishing an unscored iteration.
                    await writeFile(join(stage, 'compiled.json'), JSON.stringify(design), { flag: 'wx' });
                    await rename(stage, join(dir, 'unreviewed-' + crypto.randomUUID()));
                    throw error;
                }

                if (decision && !decision.publish) return false;

                await writeFile(join(stage, 'preview.json'), JSON.stringify({ ...model, iterationId: decision?.id, revision: crypto.randomUUID() }), { flag: 'wx' });
            }

            if (!same(original, await readPair(source))) throw new Error('Source changed during editing');
            signal.throwIfAborted();

            for (const name of files) await rename(join(stage, name), join(source, name));

            if (compile) await rename(join(stage, 'preview.json'), join(dir, 'preview.json'));
            else await rm(join(dir, 'preview.json'), { force: true });

            return Boolean(compile);
        } finally {

            await rm(stage, { recursive: true, force: true });
        }
    } finally {

        if (!draft) await rm(scratch, { recursive: true, force: true });
    }
}

export const $$experiment = { startDraft, sketches, freezeTerrain, freeze, edit, create, get, list, preview, replay, readDraft, readSource, getIterations, saveIteration } as const;
