import { execFile, type ExecFileException } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StressAnswer, StressProblem } from '@repo/physics';
import {
    DesignFormatError,
    type DesignPreview,
    gradeFor,
    gradeOf,
    type StressRecord,
    StressRecordZod,
    type StressReport,
    type StressRun,
    type StressSetup,
    type StressTest,
    StressTestZod,
} from '@repo/types';

import { $$experiment, type Workspace } from './experiment.ts';
import { readFaces, suggestStress } from './stress-setup.ts';

const FILE = 'stress.json';

const MAX_TESTS = 24;

/** One test takes up to 750 MB for a few seconds, so a small server runs them one after another. */
const RUNNING = Math.min(process.constrainedMemory() || Infinity, totalmem()) > 6e9 ? 2 : 1;

/** Tests that may wait for their turn. */
const WAITING = 6;

/** The slowest real parts take up to a minute on a busy laptop. */
const TIME_LIMIT = 120_000;

/** Pictures of the last tests, so that opening one again takes no calculation. */
const KEPT = 16;

type Model = Pick<DesignPreview, 'parts' | 'joints'>;

interface Options {
    /** The design to test; the saved one when absent. */
    model?: Model;
    signal?: AbortSignal;
}

const answers = new Map<string, Promise<StressAnswer>>();

let running = 0;

const queue: (() => void)[] = [];

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

function findPart({ parts }: Model, partId: string) {

    const part = parts.find(({ id }) => id === partId);

    if (!part) throw new DesignFormatError('The design has no part ' + partId + '. Its parts are ' + parts.map(({ id }) => id).join(', ') + '.');

    return part;
}

type ModelPart = Model['parts'][number];

function strengthOf({ material }: ModelPart, { grade, allowance = 1 }: Pick<StressTest, 'grade' | 'allowance'>): StressProblem['strength'] {

    const found = grade ? gradeOf(grade) : gradeFor(material.name);

    if (!found) throw new DesignFormatError('“' + material.name + '” does not say how strong the material is. Pick a grade for the test.');

    const { name, youngGPa, poisson, limitMPa, ultimateMPa, crushMPa } = found;

    return {
        name,
        youngGPa,
        poisson,
        limitMPa: limitMPa * allowance,
        ...(ultimateMPa && { ultimateMPa: ultimateMPa * allowance }),
        ...(crushMPa && { crushMPa: crushMPa * allowance }),
        ...(found.brittle && { brittle: true }),
    };
}

/** Changes whenever the result of a test could: with the shape, the weight and the strength, but not with the colour. */
const fingerprintOf = (part: ModelPart, test: Pick<StressTest, 'grade' | 'allowance'>) => {

    const found = test.grade ?? gradeFor(part.material.name)?.id;

    return hash([part.mesh.vertices.map(({ x, y, z }) => [x, y, z]), part.mesh.triangles, part.material.density, found]);
};

function report(record: StressRecord, model: Model): StressReport {

    const part = model.parts.find(({ id }) => id === record.partId);

    return { ...record, stale: !part || fingerprintOf(part, record) !== record.fingerprint };
}

async function wait(signal?: AbortSignal) {

    signal?.throwIfAborted();

    if (running < RUNNING) return void running++;

    if (queue.length >= WAITING) throw new DesignFormatError('Other stress tests are still running. Try again in a moment.');

    await new Promise<void>((resolve, reject) => {

        const start = () => {

            signal?.removeEventListener('abort', leave);
            resolve();
        };

        const leave = () => {

            queue.splice(queue.indexOf(start), 1);
            reject(signal!.reason);
        };

        queue.push(start);
        signal?.addEventListener('abort', leave, { once: true });
    });
}

/** Hands the free place straight to the next one waiting, so nobody can jump the queue. */
function release() {

    const next = queue.shift();

    if (next) next();
    else running--;
}

/** An answer takes a few megabytes. */
const MOST_OUTPUT = 64 * 1024 * 1024;

const WORKER = fileURLToPath(new URL('./stress-worker.ts', import.meta.url));

// When the container runs out of memory, Linux should stop the calculation and not the server.
const EXPENDABLE = ['-c', '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"', 'sh'];

/**
 * Runs the calculation in a process of its own. It cannot hold up the server,
 * and all of its memory is free again as soon as it ends.
 */
async function calculate(problem: StressProblem, signal?: AbortSignal): Promise<StressAnswer> {

    await wait(signal);

    try {

        const limit = AbortSignal.timeout(TIME_LIMIT);

        const node = process.execPath.endsWith('node') ? process.execPath : 'node';

        const command = [node, '--disable-warning=ExperimentalWarning', '--max-old-space-size=512', WORKER];

        const [file, ...args] = process.platform === 'linux' ? ['sh', ...EXPENDABLE, ...command] : command;

        const { error, output, log } = await new Promise<{ error: ExecFileException | null; output: string; log: string }>((resolve) => {

            const child = execFile(
                file,
                args,
                {
                    // It needs none of the server's settings, let alone its keys.
                    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' },
                    signal: signal ? AbortSignal.any([signal, limit]) : limit,
                    killSignal: 'SIGKILL',
                    maxBuffer: MOST_OUTPUT,
                },
                (error, output, log) => resolve({ error, output, log }),
            );

            // A process that ends early closes its input. How it ended says what happened.
            child.stdin?.on('error', () => undefined);
            child.stdin?.end(JSON.stringify(problem));
        });

        signal?.throwIfAborted();

        if (limit.aborted) throw new DesignFormatError('This part takes too long to test. Very large thin sheets and parts full of narrow gaps need the most time.');

        if (error?.signal) throw new DesignFormatError('The server ran out of memory during this test. Try again in a moment, or test a part with fewer small details.');

        // Passed on as it is, a missing program would look like a missing design.
        if (error) throw new Error('The stress test could not run: ' + (log.trim() || error.message).slice(-500));

        const { answer, refusal } = JSON.parse(output) as { answer?: StressAnswer; refusal?: string };

        if (!answer) throw new DesignFormatError(refusal ?? 'This part could not be tested.');

        return answer;
    } finally {

        release();
    }
}

/** The answer to a test, from memory when nothing that matters has changed. */
async function solve(part: ModelPart, test: StressTest, signal?: AbortSignal): Promise<StressAnswer> {

    const strength = strengthOf(part, test);

    const { holds, loads, gravity } = test;

    const key = hash([fingerprintOf(part, test), strength, holds, loads, gravity]);

    const known = answers.get(key);

    if (known) {

        answers.delete(key);
        answers.set(key, known);

        // Whoever started it may have walked away. That does not stop anybody else who wants the answer.
        return known.catch((error: unknown) => {

            if (error instanceof DesignFormatError || signal?.aborted) throw error;

            return solve(part, test, signal);
        });
    }

    const answer = calculate({ mesh: part.mesh, density: part.material.density, strength, test: { holds, loads, gravity } }, signal);

    answers.set(key, answer);
    answer.catch(() => answers.get(key) === answer && answers.delete(key));

    for (const old of answers.keys()) {

        if (answers.size <= KEPT) break;
        answers.delete(old);
    }

    return answer;
}

interface Saved {
    tests: StressRecord[];
    /** What this version of the app cannot read, such as a grade that came later. It goes back into the file as it is. */
    others: unknown[];
    /** The file itself makes no sense, so the next change sets it aside and starts a new one. */
    isDamaged?: boolean;
}

async function read(workspace: Workspace): Promise<Saved> {

    const path = join(workspace.root, workspace.experimentId, FILE);

    try {

        if (!(await lstat(path)).isFile()) throw new Error('Expected a regular stress file');

        const { tests: items } = JSON.parse(await readFile(path, 'utf8')) as { tests: unknown[] };

        const tests: StressRecord[] = [],
            others: unknown[] = [];

        for (const item of items) {

            const { data } = StressRecordZod.safeParse(item);

            if (data) tests.push(data);
            else others.push(item);
        }

        return { tests, others };
    } catch (error) {

        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { tests: [], others: [] };

        // Broken JSON, or JSON without a list in it.
        if (error instanceof SyntaxError || error instanceof TypeError) return { tests: [], others: [], isDamaged: true };
        throw error;
    }
}

/** The last queued change of each experiment. */
const changing = new Map<string, Promise<unknown>>();

/** Each change reads the file and writes it back, so two at once would lose one of them. */
function change(workspace: Workspace, edit: (tests: StressRecord[]) => StressRecord[]): Promise<void> {

    const path = join(workspace.root, workspace.experimentId, FILE);

    const turn = (changing.get(path) ?? Promise.resolve()).then(async () => {

        const { tests, others, isDamaged } = await read(workspace);

        const next = edit(tests);

        const stage = join(workspace.root, workspace.experimentId, '.stress-' + crypto.randomUUID());

        try {

            await writeFile(stage, JSON.stringify({ tests: [...next, ...others] }), { flag: 'wx' });

            if (isDamaged) await rename(path, path + '.damaged-' + Date.now());
            await rename(stage, path);
        } catch (error) {

            await rm(stage, { force: true });
            throw error;
        }
    });

    const settled = turn.catch(() => undefined);

    changing.set(path, settled);
    void settled.then(() => changing.get(path) === settled && changing.delete(path));

    return turn;
}

/** The saved tests with a free place for a new one, or as they are when it takes the place of an old one. */
function makeRoom(tests: StressRecord[], id: string, author: StressRecord['author'], { parts }: Model) {

    if (tests.length < MAX_TESTS || tests.some((test) => test.id === id)) return tests;

    const isGone = ({ partId }: StressRecord) => !parts.some(({ id: part }) => part === partId);

    const isOfAgent = (test: StressRecord) => test.author === 'agent';

    // Nobody can see a test of a part that is gone. The agent works on unfinished models and cannot
    // delete, so it gives up its own oldest one before one of a person.
    const order = author === 'agent' ? [(test: StressRecord) => isOfAgent(test) && isGone(test), isOfAgent, isGone] : [isGone];

    const oldest = order.map((fits) => tests.findIndex(fits)).find((at) => at >= 0);

    if (oldest === undefined) throw new DesignFormatError('A design can keep ' + MAX_TESTS + ' stress tests. Delete one first.');

    return tests.toSpliced(oldest, 1);
}

const modelOf = async (workspace: Workspace, model?: Model) => model ?? $$experiment.preview(workspace);

/** Saved tests of a design, oldest first. */
async function list(workspace: Workspace, { model }: Options = {}): Promise<StressReport[]> {

    const { tests } = await read(workspace);

    if (!tests.length) return [];

    const current = await modelOf(workspace, model);

    return tests.map((test) => report(test, current));
}

/** Calculates a test and saves it, in place of the one with the same ID. */
async function run(workspace: Workspace, input: StressTest, { model, signal, author = 'user' }: Options & { author?: StressRecord['author'] } = {}): Promise<StressRun> {

    const test = StressTestZod.parse(input);

    const current = await modelOf(workspace, model);

    const part = findPart(current, test.partId);

    // Without room for it, nobody should have to wait for the answer first.
    makeRoom((await read(workspace)).tests, test.id, author, current);

    const { figures, field } = await solve(part, test, signal);

    signal?.throwIfAborted();

    const record = StressRecordZod.parse({ ...test, figures, fingerprint: fingerprintOf(part, test), testedAt: new Date().toISOString(), author });

    await change(workspace, (tests) => {

        const at = tests.findIndex(({ id }) => id === test.id);

        // A test that a person set up stays theirs when the agent repeats it.
        if (tests[at]?.author === 'user') record.author = 'user';

        return at < 0 ? [...makeRoom(tests, test.id, author, current), record] : tests.with(at, record);
    });

    return { report: report(record, current), field };
}

/** The picture of a saved test. It is calculated again when it is no longer in memory, on the part as it is now. */
async function open(workspace: Workspace, id: string, { model, signal }: Options = {}): Promise<StressRun> {

    const record = (await read(workspace)).tests.find((test) => test.id === id);

    if (!record) throw new DesignFormatError('This stress test no longer exists.');

    const current = await modelOf(workspace, model);

    const saved = report(record, current);

    // The part that was tested is gone, so its colours cannot be drawn on the new one.
    if (saved.stale) throw new DesignFormatError('The part has changed since this test. Run it again.');

    const { field } = await solve(findPart(current, record.partId), record, signal);

    return { report: saved, field };
}

async function remove(workspace: Workspace, id: string): Promise<void> {

    await change(workspace, (tests) => tests.filter((test) => test.id !== id));
}

/** A first test for a part, ready to run. */
async function suggest(workspace: Workspace, partId: string, { model }: Options = {}): Promise<StressSetup> {

    const current = await modelOf(workspace, model);

    const gravity = await $$experiment.get(workspace).then(
        ({ environment }) => environment.gravity,
        () => undefined,
    );

    return suggestStress(current, partId, gravity);
}

/** Faces of a part, for somebody who cannot click on them. */
async function faces(workspace: Workspace, partId: string, { model }: Options = {}) {

    return readFaces(findPart(await modelOf(workspace, model), partId).mesh);
}

export const $$stressTest = { list, run, open, remove, suggest, faces } as const;
