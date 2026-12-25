import { createHash } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { $$stress, type StressAnswer, type StressProblem } from '@repo/physics';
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

import { createCalculation } from './calculation.ts';
import { $$experiment, type Workspace } from './experiment.ts';
import { holdFirmly, readFaces, settlePoints, suggestStress } from './stress-setup.ts';

const FILE = 'stress.json';

const MAX_TESTS = 24;

/** Pictures of the last tests, so that opening one again takes no calculation. */
const KEPT = 16;

type Model = Pick<DesignPreview, 'parts' | 'joints'>;

interface Options {
    /** The design to test; the saved one when absent. */
    model?: Model;
    signal?: AbortSignal;
    /** A test of the team goes before those of accounts anybody can create. */
    isTeam?: boolean;
}

const calculate = createCalculation<StressProblem, StressAnswer>({
    worker: new URL('./stress-worker.ts', import.meta.url),
    // The slowest real parts take up to a minute on a busy laptop.
    timeLimit: 120_000,
    // The most detailed part a design may have needs more than 256.
    heap: 384,
    maxWaiting: 6,
    busy: 'Other stress tests are still running. Try again in a moment.',
    tooSlow: 'This part takes too long to test. Very large thin sheets and parts full of narrow gaps need the most time.',
    outOfMemory: 'The server ran out of memory during this test. Try again in a moment, or test a part with fewer small details.',
});

const answers = new Map<string, Promise<StressAnswer>>();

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

/** Raise this when the calculation gives other figures for the same part and test, so that saved tests count as outdated. */
const CALCULATION = 2;

/** Changes whenever the result of a test could: with the calculation, the shape, the weight and the strength, but not with the colour. */
const fingerprintOf = (part: ModelPart, test: Pick<StressTest, 'grade' | 'allowance'>) => {

    const found = test.grade ?? gradeFor(part.material.name)?.id;

    return hash([CALCULATION, part.mesh.vertices.map(({ x, y, z }) => [x, y, z]), part.mesh.triangles, part.material.density, found]);
};

function report(record: StressRecord, model: Model): StressReport {

    const part = model.parts.find(({ id }) => id === record.partId);

    return { ...record, stale: !part || fingerprintOf(part, record) !== record.fingerprint };
}

/** The answer to a test, from memory when nothing that matters has changed. */
async function solve(part: ModelPart, test: StressTest, options: Pick<Options, 'signal' | 'isTeam'>): Promise<StressAnswer> {

    const strength = strengthOf(part, test);

    const { holds, loads, gravity } = test;

    const key = hash([fingerprintOf(part, test), strength, holds, loads, gravity]);

    const known = answers.get(key);

    if (known) {

        answers.delete(key);
        answers.set(key, known);

        // Whoever started it may have walked away. That does not stop anybody else who wants the answer.
        return known.catch((error: unknown) => {

            if (error instanceof DesignFormatError || options.signal?.aborted) throw error;

            return solve(part, test, options);
        });
    }

    const answer = calculate({ mesh: part.mesh, density: part.material.density, strength, test: { holds, loads, gravity } }, options);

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
async function run(workspace: Workspace, input: StressTest, { model, signal, isTeam, author = 'user' }: Options & { author?: StressRecord['author'] } = {}): Promise<StressRun> {

    const test = StressTestZod.parse(input);

    const current = await modelOf(workspace, model);

    const part = findPart(current, test.partId);

    // Without room for it, nobody should have to wait for the answer first.
    makeRoom((await read(workspace)).tests, test.id, author, current);

    const { figures, field } = await solve(part, test, { signal, isTeam });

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
async function open(workspace: Workspace, id: string, { model, signal, isTeam }: Options = {}): Promise<StressRun> {

    const record = (await read(workspace)).tests.find((test) => test.id === id);

    if (!record) throw new DesignFormatError('This stress test no longer exists.');

    const current = await modelOf(workspace, model);

    const saved = report(record, current);

    // The part that was tested is gone, so its colours cannot be drawn on the new one.
    if (saved.stale) throw new DesignFormatError('The part or the calculation has changed since this test. Run it again.');

    const { field } = await solve(findPart(current, record.partId), record, { signal, isTeam });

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

/** A test by somebody who cannot click on the part: points that miss it a little go to the nearest face. */
function settle(test: StressTest, model: Model) {

    return settlePoints(findPart(model, test.partId), test);
}

/** Another try at a test that was refused because its holds leave the part free to move. Absent for every other error, and when nothing is left to hold. */
async function hold(workspace: Workspace, test: StressTest, error: unknown, { model }: Options = {}) {

    if (!$$stress.isLoose(error)) return undefined;

    const current = await modelOf(workspace, model);

    const firm = holdFirmly(findPart(current, test.partId), test, (await suggest(workspace, test.partId, { model: current })).holds);

    // The reason names the way the part was free to move.
    return firm && { test: firm.test, note: error.message.split(' under this load')[0] + ' with these holds, so ' + firm.note };
}

/** Faces of a part, for somebody who cannot click on them. */
async function faces(workspace: Workspace, partId: string, { model }: Options = {}) {

    return readFaces(findPart(await modelOf(workspace, model), partId).mesh);
}

export const $$stressTest = { list, run, open, remove, suggest, faces, settle, hold } as const;
