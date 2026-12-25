import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'bun:test';

import { AgentError } from '@repo/agent';
import { $$experiment, changeInstructions } from '@repo/harness';
import type { AgentProvider } from '@repo/agent';
import type { AgentRequest, ExperimentEvent, MeshData, TeamAgent, TestPlan } from '@repo/types';
import type { DesignSandbox } from '@repo/harness';

import { createContext } from './index.ts';
import { takeTargets } from './targets.ts';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const wheel = await readFile(new URL('design.ts', reference), 'utf8');

const assembly = await readFile(new URL('assembly.json', reference), 'utf8');

const bookEnd = 'A book end with an upright plate of 100 x 4 x 120 mm';

const plan: TestPlan = {
    seconds: 1,
    part: 'axle',
    axis: 'x',
    driver: null,
    checks: [
        { metric: 'width', operator: 'atMost', target: 100 },
        { metric: 'height', operator: 'atLeast', target: 120 },
        { metric: 'height', operator: 'atMost', target: 120 },
    ],
    unsupported: [],
};

const taller = { changes: [{ quote: '140 mm tall', metric: 'height', atLeast: 140, atMost: 140 }] };

let root: string;

beforeEach(async () => {

    root = await mkdtemp(join(tmpdir(), 'targets-'));
});

afterEach(() => rm(root, { recursive: true, force: true }));

/** Compiles one plate whose height stands in the source. */
const sandbox: DesignSandbox = {
    async compile(source) {

        const part = { ...source.assembly.parts[0], id: 'axle' };

        const mesh: MeshData = {
            vertices: [
                { x: 0, y: 0, z: 0 },
                { x: 0.1, y: 0, z: 0 },
                { x: 0, y: Number(/\/\/ (\d+) mm/.exec(source.design)?.[1]) / 1000, z: 0 },
            ],
            triangles: [[0, 1, 2]],
        };

        return {
            parts: [{ ...part, mesh, colliders: [{ type: 'mesh', mesh }] }],
            joints: [],
            assembly: { name: 'Book end', groups: [{ name: 'Parts', components: [{ id: part.id, name: part.name, material: part.material.name }] }] },
        };
    },
};

interface Script {
    /** The planner's answers to later messages, in order. */
    answers?: unknown[];
    /** The planner answers only once the designer has begun. Without a saved design it would wait forever, because it comes first there. */
    isLate?: boolean;
    /** How high the designer builds in each attempt; nothing for no edit. */
    heights: (number | undefined)[];
    /** What the user writes while the designer works on its first attempt. */
    addition?: string;
    /** The attempt in which they write it, when it is not the first. */
    during?: number;
    /** The user stops the run right after that. */
    isStopped?: boolean;
    /** The agents the user put in the team. The lead starts all of them and passes on nothing about the targets. */
    team?: readonly TeamAgent[];
}

/** A design whose first message was planned already, and a way to send it further ones. */
async function setup(tests = plan, requirements = bookEnd) {

    const target = { root, experimentId: 'book-end' };

    await $$experiment.create(target, { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
    await $$experiment.freeze(target, tests);

    /** What the scripted model does in the run of the moment. */
    let run: AgentProvider['run'];

    const start = () => createContext(root, { hostTools: true, run: (...input) => run(...input), async cancel() {} }, sandbox);

    let ctx = start();

    async function send(message: string, { answers = [], isLate, heights, addition, during = 1, isStopped, team }: Script) {

        const asked: AgentRequest[] = [];

        const built: AgentRequest[] = [];

        const specialists: AgentRequest[] = [];

        /** What the designer read after its first prompt. */
        const heard: string[] = [];

        const said: string[] = [];

        const done = Promise.withResolvers<ExperimentEvent>();

        run = async function* (request, tools, options) {

            const base = () => ({ eventId: crypto.randomUUID(), sessionId: request.sessionId, experimentId: request.experimentId, timestamp: new Date().toISOString() });

            if (request.role === 'planner') {

                asked.push(request);

                while (isLate && !built.length) await Bun.sleep(1);

                const answer = answers[asked.length - 1] ?? { changes: [] };

                if (answer instanceof Error) throw answer;
                yield { ...base(), type: 'agent.message', message: JSON.stringify(answer) };

                return;
            }

            if (request.role === 'specialist') {

                specialists.push(request);
                yield { ...base(), type: 'agent.message', message: 'Checked it.' };
                await options?.standby?.(new AbortController().signal);

                return;
            }

            const height = heights[built.length];

            built.push(request);

            if (height) {

                await writeFile(join(request.workspace, 'design.ts'), wheel + '\n// ' + height + ' mm\n');
                await writeFile(join(request.workspace, 'assembly.json'), assembly);
            }

            if (team && built.length === 1) {

                const tasks = team.map(({ name }) => ({ name, title: 'Look at the plate', goal: 'Look at the plate.' }));

                expect((await tools!.find(({ name }) => name === 'delegate')!.run({ tasks }, new AbortController().signal)).isError).toBeFalsy();
            }

            if (addition && built.length === during) expect(ctx.sessions!.add(target.experimentId, { id: crypto.randomUUID(), text: addition })).toBe(true);

            if (isStopped) await ctx.sessions!.cancel(target.experimentId, request.sessionId);

            // The run ends once the lead has nothing left to read.
            for (let more; (more = await options?.standby?.(new AbortController().signal));) heard.push(more);
            yield { ...base(), type: 'agent.message', message: 'I propose 100 mm tall instead.' };
        };

        ctx.store.emit = (event) => {

            if (event.type === 'agent.progress') said.push(event.message);

            if (event.type === 'agent.completed' || event.type === 'agent.failed' || event.type === 'agent.cancelled') done.resolve(event);
        };

        await ctx.sessions!.sendMessage(target.experimentId, message, { autoEvaluate: true, withTeam: Boolean(team), agents: team });

        return { asked, built, specialists, heard, said, end: await done.promise };
    }

    /** For each scored version whether it passed and the height it was asked for. */
    const verdicts = async () =>
        (await $$experiment.getIterations(target)).map(({ evaluation, objectives }) => [evaluation.passed, objectives?.find(({ metric }) => metric === 'height')?.target]);

    const height = async () => Math.round(Math.max(...(await $$experiment.preview(target)).parts[0].mesh.vertices.map(({ y }) => y)) * 1000);

    /** A new server finds only what lies on the disk. */
    const restart = () => {

        ctx = start();
    };

    return { target, send, verdicts, height, restart };
}

test('a later message with a new size is judged by the new size', async () => {

    const { target, send, verdicts, height } = await setup();

    // The first message is what the checks were made from, so nobody has to search it again.
    const first = await send(bookEnd, { heights: [120] });

    expect(first.asked).toEqual([]);
    expect(await verdicts()).toEqual([[true, 120]]);

    const message = 'Make the upright plate 140 mm tall and add one triangular rib';

    const { asked, built, heard, said, end } = await send(message, { answers: [taller], isLate: true, heights: [140] });

    expect(end.type).toBe('agent.completed');
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toBe(message);
    expect(asked[0].instructions).toStartWith(changeInstructions);
    expect(asked[0].instructions).toContain('{"metric":"height","operator":"atMost","target":120}');
    expect(asked[0].instructions).toContain('"parts":[{"id":"axle","sizeMm":[100,120,0]}]');
    // Nothing an agent wrote reaches the planner.
    expect(JSON.stringify(asked[0])).not.toContain('I propose');

    expect(said).toContain('Checks changed · height 120 → 140 mm');
    expect(built).toHaveLength(1);
    // The designer does not wait for the planner. It starts by the old checks, knows that, and hears about the new ones once.
    expect(built[0].instructions).toContain('height ≥120 mm, height ≤120 mm');
    expect(built[0].instructions).toContain('is reading the message for changed targets right now');
    expect(heard).toHaveLength(1);
    expect(heard[0]).toStartWith('This comes from TendonAI, not from the user or your team.');
    expect(heard[0]).toContain('width ≤100 mm, height ≥140 mm, height ≤140 mm');
    expect(await height()).toBe(140);
    expect(await verdicts()).toEqual([
        [true, 120],
        [true, 140],
    ]);
    expect((await $$experiment.get(target, 1)).tests).toEqual(plan);
});

test('the agents of the user get the new targets, also when the lead does not pass them on', async () => {

    const { send, verdicts } = await setup();

    const team: TeamAgent[] = [
        { name: 'Plates', role: 'modeler', note: 'Round every corner' },
        { name: 'Checks', role: 'tester' },
    ];

    const first = await send(bookEnd, { heights: [120], team });

    expect(first.specialists).toHaveLength(2);

    // Nothing has changed yet, so the first request says it all.
    for (const { instructions } of first.specialists) expect(instructions).not.toContain('changed targets');

    const second = await send('Make the upright plate 140 mm tall', { answers: [taller], isLate: true, heights: [140], team });

    expect(second.end.type).toBe('agent.completed');
    expect(second.specialists).toHaveLength(2);

    // They wait until the planner has read the message.
    for (const { task, message, instructions } of second.specialists) {

        // What they read as the goal of the user still names the old height.
        expect(task.requirements).toBe(bookEnd);
        expect(message).toStartWith('Look at the plate.');
        expect(message).toContain('["140 mm tall"]');
        expect(message).toContain('width ≤100 mm, height ≥140 mm, height ≤140 mm');
        expect(message + instructions).not.toContain('≥120');
    }

    // The new height still holds for a message that names none.
    const third = await send('Paint it red', { heights: [140], team });

    for (const { instructions } of third.specialists) expect(instructions).toContain('height ≥140 mm');
    expect(third.specialists).toHaveLength(2);
    // The scripted lead wrote the same model again, which makes no new version.
    expect(await verdicts()).toEqual([
        [true, 120],
        [true, 140],
    ]);
});

test('a message without a target keeps the checks', async () => {

    const { target, send, verdicts } = await setup();

    await send(bookEnd, { heights: [120] });

    const { asked, heard, said, end } = await send('Make it red', { isLate: true, heights: [120] });

    expect(end.type).toBe('agent.completed');
    expect(heard).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(said.filter((message) => message.startsWith('Checks changed'))).toEqual([]);
    expect((await $$experiment.get(target)).checkSet).toBeUndefined();
    expect(await verdicts()).toEqual([[true, 120]]);
});

test('checks the message does not touch still hold', async () => {

    // The plate is 100 mm wide, so this check fails whatever its height is.
    const { send, verdicts } = await setup({ ...plan, checks: [{ metric: 'width', operator: 'atMost', target: 80 }, ...plan.checks.slice(1)] });

    const { built, said } = await send('Make it 140 mm tall', { answers: [taller], heights: [140] });

    expect(built.length).toBeGreaterThan(1);
    expect(built[0].instructions).toContain('width ≤80 mm');
    expect(said.join('\n')).toContain('Attempt limit reached');
    expect(await verdicts()).toEqual([[false, 140]]);
});

test('a target the user did not write changes nothing and ends the run', async () => {

    const { target, send, verdicts, height } = await setup();

    await send(bookEnd, { heights: [120] });

    const lower = { changes: [{ quote: '100 mm tall', metric: 'height', atLeast: 100, atMost: 100 }] };

    const { asked, built, end } = await send('Add a rib', { answers: [lower, lower], isLate: true, heights: [100] });

    expect(end).toMatchObject({ type: 'agent.failed', reason: 'Could not read whether your message changes a target. Please send it again.' });
    expect(asked).toHaveLength(2);
    expect(asked[1].instructions).toContain('The message does not say "100 mm tall"');
    // The designer had begun, and nothing of that stays.
    expect(built).toHaveLength(1);
    expect(await height()).toBe(120);
    expect((await $$experiment.get(target)).checkSet).toBeUndefined();
    expect(await verdicts()).toEqual([[true, 120]]);

    // The second answer counts when only the first one was wrong.
    const { said } = await send('Make it 140 mm tall', { answers: [{ height: 140 }, taller], heights: [140] });

    expect(said).toContain('Checks changed · height 120 → 140 mm');
});

test('a target added while the agent works counts for the version it finishes', async () => {

    const { send, verdicts } = await setup();

    const { asked, built, said, end } = await send(bookEnd, { answers: [taller], heights: [140], addition: 'Rather 140 mm tall' });

    expect(end.type).toBe('agent.completed');
    expect(asked.map(({ message }) => message)).toEqual(['Rather 140 mm tall']);
    expect(built).toHaveLength(1);
    expect(said).toContain('Checks changed · height 120 → 140 mm');
    expect(await verdicts()).toEqual([[true, 140]]);
});

test('a target added to a design without any counts from the next message on', async () => {

    const { target, send, verdicts, height } = await setup({ ...plan, checks: [] });

    const first = { ...taller, measured: { quote: 'tall', part: 'axle', axis: 'x', driver: null } };

    const { said, end } = await send(bookEnd, { answers: [first], heights: [120], addition: 'Rather 140 mm tall' });

    expect(end.type).toBe('agent.completed');
    expect(said.slice(-2)).toEqual(['Checks changed · height 140 mm', 'The changed checks count from your next message on.']);
    expect(await height()).toBe(120);
    expect(await verdicts()).toEqual([]);
    expect((await $$experiment.get(target)).objectives).toHaveLength(2);

    await send('Go on', { heights: [140] });

    expect(await height()).toBe(140);
    expect(await verdicts()).toEqual([[true, 140]]);
});

test('a target added to a run that was stopped is not forgotten', async () => {

    const { target, send, verdicts, height, restart } = await setup();

    await send(bookEnd, { heights: [120] });

    const stopped = await send('Add a rib', { heights: [140], addition: 'Rather 140 mm tall', isStopped: true });

    expect(stopped.end.type).toBe('agent.cancelled');
    expect(stopped.asked.map(({ message }) => message)).toEqual(['Add a rib']);

    restart();

    const { asked, end } = await send('Go on', { answers: [taller], heights: [140] });

    expect(end.type).toBe('agent.completed');
    expect(asked.map(({ message }) => message)).toEqual(['Rather 140 mm tall\n\nGo on']);
    expect(await height()).toBe(140);
    expect((await verdicts()).at(-1)).toEqual([true, 140]);
    expect(await $$experiment.readUnread(target)).toEqual([]);
});

test('a target that waits survives one unusable answer, and a second one gives it up', async () => {

    const { target, send } = await setup();

    await send(bookEnd, { heights: [120] });
    await send('Add a rib', { heights: [140], addition: 'Rather 140 mm tall', isStopped: true });

    const waiting = async () => (await $$experiment.readUnread(target)).map(({ text }) => text);

    // The user was asked to send the request again, so only the older words wait.
    expect((await send('Go on', { answers: ['?', '?'], heights: [] })).end.type).toBe('agent.failed');
    expect(await waiting()).toEqual(['Rather 140 mm tall']);

    const second = await send('Go on', { answers: ['?', '?'], heights: [] });

    expect(second.asked[0].message).toBe('Rather 140 mm tall\n\nGo on');
    expect(await waiting()).toEqual([]);
});

test('a finished design is not lost when an addition cannot be read', async () => {

    const { send, verdicts, height } = await setup();

    const { asked, said, end } = await send(bookEnd, { answers: ['?', '?'], heights: [100, 120], addition: 'Looks good so far, thanks', during: 2 });

    expect(end.type).toBe('agent.completed');
    expect(asked).toHaveLength(2);
    expect(await height()).toBe(120);
    expect(await verdicts()).toEqual([[false, 120]]);
    expect(said.at(-1)).toBe('Could not read whether your message changes a target. This version is saved without a score. What you added is read again with your next message.');

    // The next message scores it.
    const next = await send('Go on', { heights: [120] });

    expect(next.asked[0].message).toBe('Looks good so far, thanks\n\nGo on');
});

test('an answer that is too long counts as unusable, not as a mistake of the design', async () => {

    const { send, verdicts } = await setup();

    const { asked, built, end } = await send(bookEnd, { answers: ['x'.repeat(20_000), taller], heights: [140], addition: 'Rather 140 mm tall' });

    expect(end.type).toBe('agent.completed');
    expect(asked).toHaveLength(2);
    expect(built).toHaveLength(1);
    expect(await verdicts()).toEqual([[true, 140]]);
});

test('a vehicle asked for after a greeting gets its road', async () => {

    const { target, send } = await setup({ ...plan, checks: [] }, 'Hello');

    const { asked } = await send('Build a vehicle that travels 5 m in 3 s', { heights: [] });

    const { environment, objectives, task } = await $$experiment.get(target);

    expect(asked).toEqual([]);
    expect(environment.objects.map(({ id }) => id)).toEqual(['ground']);
    expect(objectives.map(({ metric, target: value }) => [metric, value])).toEqual([
        ['forwardDistance', 5],
        ['maximumTilt', 30],
    ]);
    expect(task.simulation?.steps).toBe(360);
    expect(task.requirements).toBe('Hello');
    expect(await $$experiment.readUnread(target)).toEqual([]);
});

test('a target is not forgotten when the model could not be asked', async () => {

    const { send, verdicts, height } = await setup();

    await send(bookEnd, { heights: [120] });

    const refused = await send('Make it 140 mm tall', { answers: [new AgentError('Too many requests.')], isLate: true, heights: [140] });

    expect(refused.end).toMatchObject({ type: 'agent.failed', reason: 'Too many requests.' });
    expect(await height()).toBe(120);

    const { asked } = await send('Try again', { answers: [taller], heights: [140] });

    expect(asked.map(({ message }) => message)).toEqual(['Make it 140 mm tall\n\nTry again']);
    expect((await verdicts()).at(-1)).toEqual([true, 140]);

    // Once read, it is not read again.
    expect((await send('Add a rib', { heights: [140] })).asked.map(({ message }) => message)).toEqual(['Add a rib']);
});

test('the planner gets the size of a part as it stands', async () => {

    const { target, send } = await setup();

    await send(bookEnd, { heights: [120] });

    // Turned a quarter about z, the plate is 120 mm wide and 100 mm high.
    const turned = JSON.parse(assembly) as { parts: { transform: { rotation: object } }[] };

    turned.parts[0].transform.rotation = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    let instructions = '';

    await $$experiment.edit(
        target,
        (path) => writeFile(join(path, 'assembly.json'), JSON.stringify(turned)),
        new AbortController().signal,
        (source) => sandbox.compile(source, new AbortController().signal),
    );
    await takeTargets(
        {
            target,
            progress() {},
            signal: new AbortController().signal,
            async ask(text) {

                instructions = text;

                return '{"changes":[]}';
            },
        },
        '20 mm taller',
    );

    expect(instructions).toContain('"parts":[{"id":"axle","sizeMm":[120,100,0]}]');
});

test('a finished design stays finished when a late wish cannot be read', async () => {

    const { send } = await setup({ ...plan, checks: [] });

    const { said, end } = await send(bookEnd, { answers: ['?', '?'], heights: [120], addition: 'Rather 140 mm tall' });

    expect(end.type).toBe('agent.completed');
    expect(said.at(-1)).toBe('Could not read whether your message changes a target. The checks stay as they are for now. What you added is read again with your next message.');
});
