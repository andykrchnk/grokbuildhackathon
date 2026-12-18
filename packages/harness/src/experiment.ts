import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rename, rm, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

import {
    DesignFormatError,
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

async function get(workspace: Workspace): Promise<Experiment> {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    return ExperimentZod.parse({
        id: workspace.experimentId,
        task: await readJson(join(dir, 'task.json')),
        environment: await readJson(join(dir, 'environment.json')),
        objectives: await readJson(join(dir, 'objectives.json')),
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

    const stat = await lstat(path);

    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2_000_000) throw new Error('Invalid design source');

    return readFile(path, 'utf8');
}

async function parseFiles(dir: string) {

    const design = await readFileText(dir, 'design.ts');

    const json = await readFileText(dir, 'assembly.json');

    let assembly: unknown;

    try {

        assembly = JSON.parse(json);
    } catch {

        throw new DesignFormatError('assembly.json: expected valid JSON');
    }

    return $$cad.validateSource({ design, assembly });
}

async function readSource(workspace: Workspace) {

    const dir = directory(workspace);

    await ensureDirectory(dir);

    const path = join(dir, 'workspace');

    await ensureDirectory(path);

    return parseFiles(path);
}

// Providers work on a disposable copy. Only the two source files can come back.
async function edit(workspace: Workspace, run: (path: string) => Promise<void>, signal: AbortSignal) {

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

    const scratch = await mkdtemp(join(tmpdir(), 'engineering-'));

    try {

        const original = new Map<string, string>();

        for (const name of files) {

            const text = await readFileText(source, name);

            original.set(name, text);
            await writeFile(join(scratch, name), text, { flag: 'wx' });
        }

        signal.throwIfAborted();
        await run(scratch);
        signal.throwIfAborted();
        await ensureDirectory(scratch);
        await ensureDirectory(source);

        const stage = await mkdtemp(join(dir, '.edit-'));

        try {

            let changed = false;

            for (const name of files) {

                if ((await readFileText(source, name)) !== original.get(name)) throw new Error('Source changed during editing');

                const text = await readFileText(scratch, name);

                if (text !== original.get(name)) changed = true;
                await writeFile(join(stage, name), text, { flag: 'wx' });
            }

            if (!changed) return;
            await parseFiles(stage);
            signal.throwIfAborted();

            for (const name of files) await rename(join(stage, name), join(source, name));
        } finally {

            await rm(stage, { recursive: true, force: true });
        }
    } finally {

        await rm(scratch, { recursive: true, force: true });
    }
}

export const $$experiment = { edit, create, get, list, readSource, getIterations, saveIteration } as const;
