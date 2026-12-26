import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import { open, mkdir, mkdtemp, link, rename, rm, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

import {
    DesignFormatError,
    DesignDraftZod,
    type DesignDraft,
    TestPlanZod,
    SketchPartZod,
    type SketchPart,
    testUnits,
    type TestPlan,
    CheckSetZod,
    UnreadMessagesZod,
    type UnreadMessages,
    type CheckSet,
    SimulationResultZod,
    DesignPreviewZod,
    type DesignPreview,
    EnvironmentZod,
    type Environment,
    MaterialChangeZod,
    changeMaterial,
    type MaterialChange,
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
    type Version,
} from '@repo/types';
import { $$cad } from '@repo/cad';

const files = ['design.ts', 'assembly.json'] as const;

// The targets are read from the checks themselves, which never change.
const IterationMetadataZod = IterationZod.omit({ evaluation: true, objectives: true, measured: true, unmeasured: true });

// The newest version of an unfinished edit that builds. It lives beside the saved design until
// the edit ends, so neither a failed run nor a server restart loses what the user already saw.
const DRAFT = 'draft.json';

// Prefix of the directory a draft moves to while it becomes the saved design.
const KEEPING = '.keep-';

// A course the experiment is judged on, with the targets that belong to it. Frozen once, it replaces the brief's own.
const TERRAIN = 'terrain.json';

// The checks that took the place of the first ones, each in a file named after its number. The first set is number 1
// and stays where it always was: in tests.json, objectives.json or terrain.json.
const CHECKS = 'checks';

// Messages of the user that nobody has searched for new targets yet, because the run they were written to ended first.
const UNREAD = 'unread.json';

const checkSetFile = /^([1-9]\d*)\.json$/;

// Saved designs no check was run on. The tested ones are in `iterations`, with what was measured.
const VERSIONS = 'versions';

// When it was saved, in milliseconds, and its revision.
const versionFile = /^(\d{13})-([0-9a-f-]{36})\.json\.gz$/;

// The whole experiment is stored as one file, so its history must stay bounded.
const MAX_VERSIONS = 30;

const compress = promisify(gzip);

const decompress = promisify(gunzip);

// Where removed experiments wait in the store. The dot keeps it from being an experiment ID.
const TRASH = '.trash';

// The throwaway name of an experiment until its files are complete.
const STAGED = 'staged-';

const stagedName = /^staged-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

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

/**
 * Creates the experiment unless its directory already exists; true when this call created it.
 * The files are staged under a throwaway ID and renamed, so the directory is whole or absent
 * and existing files are never replaced.
 */
async function ensure(workspace: Workspace, input: ExperimentInput): Promise<boolean> {

    const dir = directory(workspace);

    const exists = await lstat(dir).then(
        () => true,
        (error: NodeJS.ErrnoException) => {

            if (error.code === 'ENOENT') return false;
            throw error;
        },
    );

    if (exists) return false;

    const staged = { root: workspace.root, experimentId: STAGED + crypto.randomUUID() };

    try {

        await create(staged, input);
        await rename(directory(staged), dir);
    } catch (error) {

        await rm(directory(staged), { recursive: true, force: true });

        // A concurrent call created it first.
        if (error instanceof Error && 'code' in error && (error.code === 'EEXIST' || error.code === 'ENOTEMPTY')) return false;
        throw error;
    }

    workspace.emit?.({ type: 'experiment.created', eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), experimentId: workspace.experimentId });

    return true;
}

/** Takes the place of an answer when there is no such file. */
function ifMissing<T>(value: T) {

    return (error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return value;
        throw error;
    };
}

/** Renames a directory; false when it does not exist. */
async function move(from: string, to: string): Promise<boolean> {

    return rename(from, to).then(
        () => true,
        (error: NodeJS.ErrnoException) => {

            if (error.code === 'ENOENT') return false;
            throw error;
        },
    );
}

/** Takes the experiment out of the store without erasing it; false when this store has no files for it. */
async function remove(workspace: Workspace): Promise<boolean> {

    const dir = directory(workspace);

    await mkdir(join(workspace.root, TRASH), { recursive: true });

    return move(dir, join(workspace.root, TRASH, workspace.experimentId));
}

/** Brings a removed experiment back; false when there is none. */
async function restore(workspace: Workspace): Promise<boolean> {

    return move(join(workspace.root, TRASH, IdentifierZod.parse(workspace.experimentId)), directory(workspace));
}

/** The folders that hold the files of an experiment, wherever it is. */
const placesOf = (workspace: Workspace) => [join(workspace.root, TRASH, IdentifierZod.parse(workspace.experimentId)), directory(workspace)];

/** Deletes the files of an experiment for good, a removed one too. Nothing to delete is fine, so it can be repeated. */
async function erase(workspace: Workspace) {

    // The removed one goes first: it could be on its way back to the other place.
    for (const path of placesOf(workspace)) await rm(path, { recursive: true, force: true });
}

/** How many bytes the files of an experiment take, a removed one too. */
async function sizeOf(workspace: Workspace): Promise<number> {

    let bytes = 0;

    for (const path of placesOf(workspace)) {

        // Files come and go while somebody works on the design.
        for (const entry of await readdir(path, { recursive: true, withFileTypes: true }).catch(ifMissing([]))) {

            if (entry.isFile()) bytes += (await lstat(join(entry.parentPath, entry.name)).catch(ifMissing({ size: 0 }))).size;
        }
    }

    return bytes;
}

async function freeze(workspace: Workspace, tests: TestPlan) {

    await freezeFile(workspace, 'tests.json', TestPlanZod.parse(tests));
}

async function freezeTerrain(workspace: Workspace, input: ExperimentInput) {

    await freezeFile(workspace, TERRAIN, ExperimentZod.parse({ ...input, id: workspace.experimentId }));
}

/**
 * Freezes checks that take the place of the set with the number `after`. Every earlier set stays, because iterations were
 * judged by it. Fails when another set took that place meanwhile.
 */
async function freezeChecks(workspace: Workspace, after: number, checks: CheckSet) {

    await mkdir(join(directory(workspace), CHECKS), { recursive: true });
    await freezeFile(workspace, join(CHECKS, after + 1 + '.json'), CheckSetZod.parse(checks));
}

async function readUnread(workspace: Workspace): Promise<UnreadMessages> {

    return UnreadMessagesZod.parse(await readJson(join(directory(workspace), UNREAD)).catch(ifMissing([])));
}

async function writeUnread(workspace: Workspace, messages: UnreadMessages) {

    const file = join(directory(workspace), UNREAD);

    if (!messages.length) return rm(file, { force: true });

    const stage = file + '-' + crypto.randomUUID();

    try {

        await writeFile(stage, JSON.stringify(UnreadMessagesZod.parse(messages)), { flag: 'wx' });
        await rename(stage, file);
    } finally {

        await rm(stage, { force: true });
    }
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

/** The number of the checks that count now. */
async function newestCheckSet(dir: string) {

    const names = await readdir(join(dir, CHECKS)).catch(ifMissing([]));

    return Math.max(1, ...names.map((name) => Number(checkSetFile.exec(name)?.[1] ?? 1)));
}

/** The experiment with the checks that count now, or with an earlier set of them. */
async function get(workspace: Workspace, checkSet?: number): Promise<Experiment> {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const names = await readdir(dir);

    const number = checkSet ?? (await newestCheckSet(dir));

    const changed = number > 1 ? CheckSetZod.parse(await readJson(join(dir, CHECKS, number + '.json'))) : undefined;

    const first = names.includes(TERRAIN)
        ? ExperimentZod.parse(await readJson(join(dir, TERRAIN)))
        : ExperimentZod.parse({
              id: workspace.experimentId,
              task: await readJson(join(dir, 'task.json')),
              environment: await readJson(join(dir, 'environment.json')),
              objectives: await readJson(join(dir, 'objectives.json')),
          });

    const info = changed && { checkSet: { number, said: changed.said } };

    if (changed && 'objectives' in changed) {

        const { simulation } = first.task;

        return ExperimentZod.parse({
            ...first,
            ...info,
            task: { ...first.task, ...(simulation && { simulation: { ...simulation, steps: changed.steps ?? simulation.steps } }) },
            objectives: changed.objectives,
        });
    }

    if (first.task.simulation || first.objectives.length) return first;

    const tests = changed?.tests ?? (names.includes('tests.json') ? TestPlanZod.parse(await readJson(join(dir, 'tests.json'))) : undefined);

    if (!tests) return first;

    return ExperimentZod.parse({
        ...first,
        ...info,
        tests,
        ...(tests.checks.length && {
            task: { ...first.task, simulation: { timeStep: 1 / 120, steps: Math.round(tests.seconds * 120), trackPartId: tests.part } },
            objectives: tests.checks.map((check, index) => ({ ...check, id: 'test-' + index, unit: testUnits[check.metric] })),
        }),
    });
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

    const { evaluation } = iteration;

    const metadata = IterationMetadataZod.parse(iteration);

    if (metadata.experimentId !== workspace.experimentId) throw new Error('Iteration identity mismatch');

    const history = await historyDirectory(workspace);

    const staging = await mkdtemp(join(directory(workspace), '.iteration-'));

    try {

        await mkdir(join(staging, 'source'));
        await mkdir(join(staging, 'artifacts'));

        const options = { flag: 'wx', mode: 0o444 };

        await writeFile(join(staging, 'source/design.ts'), source.design, options);
        await writeFile(join(staging, 'source/assembly.json'), JSON.stringify(source.assembly, null, 2), options);

        for (const [name, value] of Object.entries({ iteration: metadata, evaluation })) await writeFile(join(staging, name + '.json'), JSON.stringify(value), options);

        // Shapes and motion take several megabytes, a fifth of it compressed.
        for (const [name, value] of Object.entries({ assembly: design, simulation }))
            await writeFile(join(staging, name + '.json.gz'), await compress(JSON.stringify(value)), options);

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

/** The tested designs, oldest first, each with the targets it was judged by. */
async function getIterations(workspace: Workspace): Promise<Iteration[]> {

    const history = await historyDirectory(workspace);

    const entries = await readdir(history, { withFileTypes: true });

    const results: Iteration[] = [];

    const sets = new Map<number, Pick<Iteration, 'objectives' | 'measured' | 'unmeasured'>>();

    for (const entry of entries) {

        if (!entry.isDirectory()) continue;

        const id = IdentifierZod.parse(entry.name);

        const snapshot = join(history, id);

        const metadata = await readJson(join(snapshot, 'iteration.json'));

        const iteration = IterationMetadataZod.parse(metadata);

        if (iteration.experimentId !== workspace.experimentId || iteration.id !== id) throw new Error('Iteration identity mismatch');

        const { checkSet = 1 } = iteration;

        let judged = sets.get(checkSet);

        if (!judged) {

            const { objectives, tests } = await get(workspace, checkSet);

            judged = {
                objectives,
                ...(tests?.checks.length && { measured: { part: tests.part, driver: tests.driver } }),
                ...(tests?.unsupported.length && { unmeasured: true }),
            };
            sets.set(checkSet, judged);
        }

        results.push(IterationZod.parse({ ...iteration, evaluation: await readJson(join(snapshot, 'evaluation.json')), ...judged }));
    }

    return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The names of the kept versions, oldest first. */
async function versionNames(workspace: Workspace) {

    const names = await readdir(join(directory(workspace), VERSIONS)).catch((error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return [];
        throw error;
    });

    return names.filter((name) => versionFile.test(name)).sort();
}

/** Saved designs that no check was run on, oldest first. `preview` and `readSource` open them by ID. */
async function getVersions(workspace: Workspace): Promise<Version[]> {

    return (await versionNames(workspace)).map((name) => {

        const [, time, id] = versionFile.exec(name) ?? [];

        return { id, createdAt: new Date(Number(time)).toISOString() };
    });
}

async function readVersion(workspace: Workspace, id: string): Promise<DesignDraft | undefined> {

    const name = (await versionNames(workspace)).find((candidate) => versionFile.exec(candidate)?.[2] === id);

    if (!name) return undefined;

    return DesignDraftZod.parse(JSON.parse((await decompress(await readFile(join(directory(workspace), VERSIONS, name)))).toString()));
}

/** Keeps the saved design in the history, unless it is there already or an iteration holds it. */
async function keepVersion(workspace: Workspace) {

    const dir = directory(workspace);

    const model = await preview(workspace).catch((error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return undefined;
        throw error;
    });

    if (!model?.revision || model.iterationId) return;

    const names = await versionNames(workspace);

    if (names.some((name) => versionFile.exec(name)?.[2] === model.revision)) return;

    await addVersion(workspace, model.revision, { source: await readSource(workspace), model }, (await lstat(join(dir, 'preview.json'))).mtimeMs);
}

/** Puts a design into the history as its newest version, whenever it was made. */
async function addVersion(workspace: Workspace, revision: string, version: DesignDraft, madeAt: number) {

    const dir = directory(workspace);

    const names = await versionNames(workspace);

    // Two versions of the same moment still have an order.
    const time = Math.max(Math.round(madeAt), Number(names.at(-1)?.slice(0, 13) ?? 0) + 1);

    const folder = join(dir, VERSIONS);

    await mkdir(folder, { recursive: true });

    const stage = join(dir, '.version-' + crypto.randomUUID());

    try {

        await writeFile(stage, await compress(JSON.stringify(version)), { flag: 'wx', mode: 0o444 });
        await rename(stage, join(folder, time + '-' + revision + '.json.gz'));
    } finally {

        await rm(stage, { force: true });
    }

    for (const name of names.slice(0, Math.max(0, names.length + 1 - MAX_VERSIONS))) await rm(join(folder, name), { force: true });
}

/** Keeps the saved design in the history, as far as possible: a full disk must not cost the user the run. */
async function tryKeepVersion(workspace: Workspace) {

    await keepVersion(workspace).catch((error: unknown) => console.error('Could not keep a version of the design', error instanceof Error ? error.name : 'unknown error'));
}

/** Replaces the saved design. The one before it and the new one stay in the history. */
async function replaceDesign(workspace: Workspace, publish: () => Promise<void>) {

    await tryKeepVersion(workspace);
    await publish();
    await tryKeepVersion(workspace);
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

/** The design files as they are now, or as a saved iteration or version was built from. */
async function readSource(workspace: Workspace, iterationId?: string) {

    if (iterationId) {

        const version = await readVersion(workspace, iterationId);

        if (version) return version.source;

        const snapshot = join(await historyDirectory(workspace), IdentifierZod.parse(iterationId));

        await ensureDirectory(snapshot);

        return parseFiles(await readPair(join(snapshot, 'source')));
    }

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const path = join(dir, 'workspace');

    await ensureDirectory(path);

    return parseFiles(await readPair(path));
}

/** Parses the design files in an agent's scratch workspace, as the harness will save them. */
async function readWorkspace(dir: string) {

    return parseFiles(await readPair(dir));
}

async function iterationFile(workspace: Workspace, id: string, file: 'assembly.json' | 'simulation.json') {

    const dir = join(await historyDirectory(workspace), IdentifierZod.parse(id));

    await ensureDirectory(dir);

    const packed = join(dir, file + '.gz');

    const info = await lstat(packed).catch((error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return undefined;
        throw error;
    });

    // Older iterations are not compressed.
    if (!info) return readJson(join(dir, file));

    if (!info.isFile()) throw new Error('Expected a regular iteration file');

    return JSON.parse((await decompress(await readFile(packed))).toString());
}

async function replay(workspace: Workspace, id: string) {

    return SimulationResultZod.parse(await iterationFile(workspace, id, 'simulation.json'));
}

/** The model of the saved design, or of a saved iteration or version. */
async function preview(workspace: Workspace, iterationId?: string): Promise<DesignPreview> {

    if (iterationId) {

        const version = await readVersion(workspace, iterationId);

        if (version) return version.model;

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
    /** Scores the finished design and says whether it replaces the saved one. A design without a verdict does. */
    review?: (source: DesignSource, design: CompiledDesign) => Promise<{ id: string; publish: boolean } | undefined>,
    repair?: (path: string, reason: string) => Promise<void>,
    /** `unedited` is called when the run leaves the saved design as it is. True scores it anyway, because it has no verdict yet. */
    early?: { draft?: InitialDraft; simulate?: (design: CompiledDesign) => void; unedited?: () => boolean | Promise<boolean> },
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

        const isEdited = !same(original, pair);

        if (!isEdited && !(await early?.unedited?.())) return false;

        let input: DesignSource;

        let design: CompiledDesign | undefined;

        for (let attempt = 1; ; attempt++) {

            signal.throwIfAborted();

            try {

                input = parseFiles(pair);
                design = last && same(last.pair, pair) ? last.design : await compile?.(input);
                break;
            } catch (error) {

                // Nobody asked for a change of a design that the run left as it is, so there is nothing to repair.
                if (!isEdited || !repair || !(error instanceof DesignFormatError) || attempt >= 3 || signal.aborted) throw error;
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

                const decision = await review?.(input, design);

                if (decision && !decision.publish) return false;

                await writeFile(join(stage, 'preview.json'), JSON.stringify({ ...model, iterationId: decision?.id, revision: crypto.randomUUID() }), { flag: 'wx' });
            }

            if (!same(original, await readPair(source))) throw new Error('Source changed during editing');
            signal.throwIfAborted();

            await replaceDesign(workspace, async () => {

                for (const name of files) await rename(join(stage, name), join(source, name));

                if (compile) await rename(join(stage, 'preview.json'), join(dir, 'preview.json'));
                else await rm(join(dir, 'preview.json'), { force: true });
            });

            return Boolean(compile);
        } finally {

            await rm(stage, { recursive: true, force: true });
        }
    } finally {

        if (!draft) await rm(scratch, { recursive: true, force: true });
    }
}

async function saveDraft(workspace: Workspace, source: DesignSource, design: CompiledDesign) {

    const dir = directory(workspace);

    const stage = join(dir, '.draft-' + crypto.randomUUID());

    try {

        await writeFile(stage, JSON.stringify({ source, model: DesignPreviewZod.parse(design) }), { flag: 'wx' });
        await rename(stage, join(dir, DRAFT));
    } catch (error) {

        await rm(stage, { force: true });
        throw error;
    }
}

async function clearDraft(workspace: Workspace) {

    await rm(join(directory(workspace), DRAFT), { force: true });
}

/**
 * Keeps the draft of an interrupted edit and says where; undefined when there is none.
 * It becomes the saved design, unless it has fewer parts than that one. Such a draft can be a
 * rewrite that had only begun, and the user would lose finished parts. It can also be a finished
 * design that is simpler, so it goes to the history, where the user can open it.
 */
async function keepDraft(workspace: Workspace): Promise<'saved' | 'history' | undefined> {

    const dir = directory(workspace);

    const source = join(dir, 'workspace');

    const stage = await mkdtemp(join(dir, KEEPING));

    try {

        // Claimed by rename first, so a draft that cannot be read is tried once. recoverDrafts takes
        // it back when the server stops before the end.
        await rename(join(dir, DRAFT), join(stage, DRAFT));

        const draft = DesignDraftZod.parse(await readJson(join(stage, DRAFT)));

        $$cad.validateSource(draft.source);

        const saved = await preview(workspace).catch(() => undefined);

        const revision = crypto.randomUUID();

        const model = { ...draft.model, iterationId: undefined, revision };

        if (saved && saved.parts.length > model.parts.length) {

            // The saved design is the older one of the two.
            await tryKeepVersion(workspace);
            await addVersion(workspace, revision, { source: draft.source, model }, (await lstat(join(stage, DRAFT))).mtimeMs);

            return 'history';
        }

        await writeFile(join(stage, 'design.ts'), draft.source.design, { flag: 'wx' });
        await writeFile(join(stage, 'assembly.json'), JSON.stringify(draft.source.assembly, null, 2), { flag: 'wx' });
        await writeFile(join(stage, 'preview.json'), JSON.stringify(model), { flag: 'wx' });

        await replaceDesign(workspace, async () => {

            for (const name of files) await rename(join(stage, name), join(source, name));
            await rename(join(stage, 'preview.json'), join(dir, 'preview.json'));
        });

        return 'saved';
    } catch (error) {

        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
        throw error;
    } finally {

        await rm(stage, { recursive: true, force: true });
    }
}

/** True when an edit left a draft, also when the server stopped while it was keeping that draft. */
async function hasDraft(dir: string) {

    const names = await readdir(dir);

    let found = names.includes(DRAFT);

    for (const name of names.filter((candidate) => candidate.startsWith(KEEPING))) {

        const claimed = join(dir, name, DRAFT);

        // A draft beside it is newer.
        if (!found) {

            found = await rename(claimed, join(dir, DRAFT)).then(
                () => true,
                (error: NodeJS.ErrnoException) => {

                    if (error.code === 'ENOENT') return false;
                    throw error;
                },
            );
        }

        await rm(join(dir, name), { recursive: true, force: true });
    }

    return found;
}

/** Keeps the drafts of edits that a stopped server left behind. Call it before any session starts. */
async function recoverDrafts(store: ExperimentStore): Promise<string[]> {

    const recovered: string[] = [];

    const entries = await readdir(store.root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {

        if (error.code === 'ENOENT') return [];
        throw error;
    });

    for (const entry of entries) {

        if (!entry.isDirectory() || !IdentifierZod.safeParse(entry.name).success) continue;

        // The server stopped while it made this one, and no design will ever know it.
        if (stagedName.test(entry.name)) {

            await rm(join(store.root, entry.name), { recursive: true, force: true });
            continue;
        }

        if (!(await hasDraft(join(store.root, entry.name)))) continue;

        const workspace = { ...store, experimentId: entry.name };

        // One unreadable draft must not keep the others from being kept.
        if (await keepDraft(workspace).catch(() => undefined)) recovered.push(entry.name);
    }

    return recovered;
}

/** The last queued material change of each experiment. */
const changing = new Map<string, Promise<void>>();

/**
 * Changes one part's material or look in the working source and the current preview. Geometry is
 * untouched, so nothing is rebuilt; the preview gets a new revision so viewers reload it.
 */
async function setMaterial(workspace: Workspace, partId: string, change: MaterialChange) {

    const dir = directory(workspace);

    // Each change reads both files and writes them back, so two at once would lose one of them.
    const turn = (changing.get(dir) ?? Promise.resolve()).then(() => writeMaterial(workspace, partId, change));

    const settled = turn.then(
        () => undefined,
        () => undefined,
    );

    changing.set(dir, settled);
    void settled.then(() => {

        if (changing.get(dir) === settled) changing.delete(dir);
    });

    return turn;
}

async function writeMaterial(workspace: Workspace, partId: string, change: MaterialChange) {

    const dir = directory(workspace);

    const source = join(dir, 'workspace');

    const pair = await readPair(source);

    const { assembly } = parseFiles(pair);

    const target = assembly.parts.find((part) => part.id === partId);

    if (!target) throw new DesignFormatError('Unknown part ' + partId);

    const material = changeMaterial(target.material, MaterialChangeZod.parse(change));

    const next = { ...assembly, parts: assembly.parts.map((part) => (part.id === partId ? { ...part, material } : part)) };

    $$cad.validateSource({ design: pair.design, assembly: next });

    const current = await preview(workspace).catch(() => undefined);

    // Another weight or grip moves differently, so the stored run no longer shows this design.
    const moves = (['density', 'friction', 'restitution'] as const).some((key) => material[key] !== target.material[key]);

    const model =
        current &&
        DesignPreviewZod.parse({
            ...current,
            revision: crypto.randomUUID(),
            iterationId: moves ? undefined : current.iterationId,
            parts: current.parts.map((part) => (part.id === partId ? { ...part, material } : part)),
            assembly: {
                ...current.assembly,
                groups: current.assembly.groups.map((group) => ({
                    ...group,
                    components: group.components.map((component) => (component.id === partId ? { ...component, material: material.name } : component)),
                })),
            },
        });

    const stage = await mkdtemp(join(dir, '.material-'));

    try {

        await writeFile(join(stage, 'assembly.json'), JSON.stringify(next, null, 2), { flag: 'wx' });

        if (model) await writeFile(join(stage, 'preview.json'), JSON.stringify(model), { flag: 'wx' });

        if (!same(pair, await readPair(source))) throw new Error('Source changed during editing');
        await rename(join(stage, 'assembly.json'), join(source, 'assembly.json'));

        if (model) await rename(join(stage, 'preview.json'), join(dir, 'preview.json'));
    } finally {

        await rm(stage, { recursive: true, force: true });
    }

    return model ?? null;
}

/**
 * Replaces the environment every later simulation of this experiment uses. The new file is
 * staged beside the old one and renamed over it, so readers see the old or the new file whole.
 * Rename replaces the read-only original because it needs only directory write access.
 */
async function setEnvironment(workspace: Workspace, input: Environment): Promise<Environment> {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const target = join(dir, 'environment.json');

    if (!(await lstat(target)).isFile()) throw new Error('Expected a regular environment file');

    // The course was frozen with the targets; the design is judged on it, not on another world.
    if ((await readdir(dir)).includes(TERRAIN)) throw new DesignFormatError('This design is tested on a fixed course, so its test world cannot be changed.');

    const environment = EnvironmentZod.parse(input);

    const stage = join(dir, '.environment-' + crypto.randomUUID());

    try {

        await writeFile(stage, JSON.stringify(environment, null, 2), { flag: 'wx', mode: 0o444 });
        await rename(stage, target);
    } catch (error) {

        await rm(stage, { force: true });
        throw error;
    }

    return environment;
}

export const $$experiment = {
    startDraft,
    saveDraft,
    clearDraft,
    keepDraft,
    recoverDrafts,
    sketches,
    freeze,
    freezeTerrain,
    freezeChecks,
    readUnread,
    writeUnread,
    edit,
    setMaterial,
    setEnvironment,
    create,
    ensure,
    remove,
    restore,
    erase,
    sizeOf,
    get,
    list,
    preview,
    replay,
    readSource,
    readFiles: readPair,
    parseFiles,
    readWorkspace,
    getIterations,
    saveIteration,
    getVersions,
} as const;
