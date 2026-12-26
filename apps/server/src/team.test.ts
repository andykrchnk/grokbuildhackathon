import { afterEach, describe, expect, test } from 'bun:test';

import { $$agent, AgentError, type AgentProvider, type HostTool, type RunOptions } from '@repo/agent';
import { recordActivity, type ActivityEntry, type AgentEvent, type AgentRequest, type TeamAgent, type TeamMember } from '@repo/types';

import { createSeats, createTeam, MAX_RETURNS, type TeamHost } from './team.ts';

type Script = (step: {
    use: (tool: string, input?: unknown) => Promise<{ text: string; isError?: boolean }>;
    /** What arrives with the results of a step. */
    news: () => string;
    /** Ends the turn; resolves with the message that woke the agent, or nothing when the team ended. */
    rest: (report: string) => Promise<string | undefined>;
    /** Says something and goes on. */
    say: (text: string) => void;
    tools: string[];
    instructions: string;
    message: string;
    model?: string;
    stopped: Promise<void>;
}) => Promise<void>;

let current = new AbortController();

afterEach(() => {

    current.abort();
    current = new AbortController();
});

/** An AI whose specialists follow scripts, found by their names. */
function createAi(scripts: Record<string, Script>, abilities: Partial<AgentProvider> = {}) {

    const requests: AgentRequest[] = [];

    const cancelled: string[] = [];

    const stops = new Map<string, () => void>();

    const provider: AgentProvider = {
        hostTools: true,
        ...abilities,
        async *run(input: AgentRequest, tools: readonly HostTool[] = [], { inbox, standby }: RunOptions = {}) {

            requests.push(input);

            const name = /You are "([^"]+)"/.exec(input.instructions)![1];

            const stopped = Promise.withResolvers<void>();

            const controller = new AbortController();

            stops.set(input.sessionId, () => {

                controller.abort();
                stopped.resolve();
            });

            const queue: AgentEvent[] = [];

            const emit = (event: object) =>
                queue.push({
                    eventId: crypto.randomUUID(),
                    sessionId: input.sessionId,
                    experimentId: input.experimentId,
                    timestamp: new Date().toISOString(),
                    ...event,
                } as AgentEvent);

            const script = scripts[name]({
                tools: tools.map((tool) => tool.name),
                instructions: input.instructions,
                message: input.message ?? '',
                model: input.model,
                stopped: stopped.promise,
                news: () => inbox?.() ?? '',
                say: (message) => emit({ type: 'agent.message', message }),
                async use(tool, value = {}) {

                    const host = tools.find((item) => item.name === tool)!;

                    const callId = crypto.randomUUID();

                    emit({ type: 'agent.tool.started', callId, tool, label: host.label?.(value) });

                    const result = await host.run(value, controller.signal);

                    emit({ type: 'agent.tool.completed', callId, tool, success: !result.isError });

                    return result;
                },
                async rest(report) {

                    emit({ type: 'agent.message', message: report });
                    await Bun.sleep(5);

                    return standby?.(controller.signal);
                },
            });

            const done = script.then(() => 'done' as const);

            for (;;) {

                const state = await Promise.race([done, Bun.sleep(2)]);

                while (queue.length) yield queue.shift()!;

                if (state === 'done') return;
            }
        },
        async cancel(sessionId) {

            cancelled.push(sessionId);
            stops.get(sessionId)?.();
        },
    };

    return { provider, requests, cancelled };
}

/** A team whose specialists follow scripts on the AI of the lead. */
function setup(scripts: Record<string, Script>, options: Partial<TeamHost> = {}, abilities: Partial<AgentProvider> = {}) {

    const events: AgentEvent[] = [];

    const shows: TeamMember[][] = [];

    const { provider, requests, cancelled } = createAi(scripts, abilities);

    const changed = new Map<string, (summary: string, parts: string[]) => void>();

    const team = createTeam({
        agent: $$agent.create(provider),
        request: { experimentId: 'design', sessionId: 'run', workspace: '/tmp', task: { requirements: 'Build a cart' } },
        tools: (member, change) => {

            changed.set(member, change);

            return [
                {
                    name: 'apply_edits',
                    description: 'Change',
                    inputSchema: { type: 'object', properties: {} },
                    label: () => 'Changing',
                    run: async (input) => {

                        const { summary, parts } = input as { summary: string; parts: string[] };

                        change(summary, parts);

                        return { text: 'ok' };
                    },
                },
            ];
        },
        emit: (event) => events.push(event),
        show: (members) => shows.push(members),
        review: async () => '{"ok":true}',
        signal: current.signal,
        seats: createSeats(10),
        programs: 3,
        ...options,
    });

    const lead = (tool: string, input: unknown = {}) => team.tools.find((item) => item.name === tool)!.run(input, current.signal);

    const log = () => events.reduce<readonly ActivityEntry[]>(recordActivity, []);

    return {
        team,
        lead,
        events,
        shows,
        log,
        requests,
        cancelled,
        member: (name: string) => shows.at(-1)?.find((item) => item.name === name),
        /** What people read about the work of a member. */
        stages: (name: string) =>
            log()
                .filter((entry) => entry.actor === name && entry.kind === 'stage')
                .map((entry) => entry.text),
        /** Waits like a lead until nobody works any more, and returns all it has heard. */
        async finish() {

            let text = '';

            while (!text.includes('Everyone is done')) text += (await lead('wait_for_team')).text + '\n';

            return text;
        },
    };
}

const task = (name: string, role = 'modeler', parts: string[] = []) => ({ name, role, title: 'Build ' + name, goal: 'Build the ' + name, parts });

describe('team', () => {

    test('the lead goes on working while specialists build, and hears what they changed and report', async () => {

        const { team, lead, member, shows } = setup({
            Axle: async ({ use, rest }) => {

                await use('apply_edits', { summary: 'Add the axle', parts: ['axle'] });
                await rest('Axle is 20 mm thick');
            },
            Wheel: async ({ rest }) => {

                await Bun.sleep(40);
                await rest('Wheel fits');
            },
        });

        expect((await lead('delegate', { tasks: [task('Axle', 'modeler', ['axle']), task('Wheel', 'modeler', ['wheel'])] })).text).toContain('Axle, Wheel started');
        // Control is back at once: both still work.
        expect(shows[0].map((item) => [item.name, item.role, item.status])).toEqual([
            ['Lead', 'lead', 'working'],
            ['Axle', 'modeler', 'working'],
            ['Wheel', 'modeler', 'working'],
        ]);

        const first = await lead('wait_for_team');

        expect(first.text).toContain('Axle is done. Report: Axle is 20 mm thick');
        expect(first.text).toContain('Axle: Add the axle (parts: axle)');
        expect(first.text).toContain('Still working: Wheel');
        expect(first.detail).toBe('1 still working');
        expect(member('Axle')?.status).toBe('done');

        const second = await lead('wait_for_team');

        expect(second.text).toContain('Wheel is done. Report: Wheel fits');
        expect(second.text).toContain('Everyone is done. Combined design: {"ok":true}');
        expect((await team.close()).map((item) => item.status)).toEqual(['done', 'done', 'done']);
    });

    test('a question reaches the other agent with its next step and the answer comes back', async () => {

        let answer = '';

        const { team, lead, log, shows } = setup({
            Axle: async ({ news, use, rest }) => {

                let question = '';

                while (!question) {

                    await Bun.sleep(3);
                    question = news();
                }

                expect(question).toContain('Wheel asks you and waits: How thick is the axle?');
                await use('send_message', { to: 'wheel', text: '20 mm, so bore 20.4 mm' });
                await rest('Done');
            },
            Wheel: async ({ use, rest }) => {

                answer = (await use('ask_teammate', { to: 'Axle', question: 'How thick is the axle?' })).text;
                await rest('Done');
            },
        });

        await lead('delegate', { tasks: [task('Axle'), task('Wheel')] });

        while (!(await lead('wait_for_team')).text.includes('Everyone is done'));

        expect(answer).toContain('Axle to you: 20 mm, so bore 20.4 mm');
        expect(shows.some((members) => members.some((item) => item.name === 'Wheel' && item.status === 'waiting' && item.waitingFor === 'Axle'))).toBe(true);
        expect(
            log()
                .filter((entry) => entry.kind === 'note')
                .map(({ actor, to, text }) => [actor, to, text]),
        ).toEqual([
            ['Wheel', 'Axle', 'How thick is the axle?'],
            ['Axle', 'Wheel', '20 mm, so bore 20.4 mm'],
        ]);
        await team.close();
    });

    test('two agents that ask each other at the same time are not stuck', async () => {

        const heard: string[] = [];

        const ask =
            (other: string): Script =>
            async ({ use, rest }) => {

                heard.push((await use('ask_teammate', { to: other, question: 'Which side is up?' })).text);
                await rest('Done');
            };

        const { team, lead } = setup({ A: ask('B'), B: ask('A') });

        await lead('delegate', { tasks: [task('A'), task('B')] });

        while (!(await lead('wait_for_team')).text.includes('Everyone is done'));
        expect(heard).toHaveLength(2);
        expect(heard.every((text) => text.includes('asks you and waits'))).toBe(true);
        await team.close();
    });

    test('a reviewer wakes the one who built a part, who still remembers its work', async () => {

        const woken: (string | undefined)[] = [];

        const { team, lead, member, log } = setup({
            Wheel: async ({ use, rest }) => {

                await use('apply_edits', { summary: 'Add the wheel', parts: ['wheel'] });

                const wish = await rest('Wheel is built');

                woken.push(wish);

                await use('apply_edits', { summary: 'Widen the bore', parts: ['wheel'] });
                woken.push(await rest('Bore is 20.4 mm now'));
            },
            Review: async ({ use, rest }) => {

                await Bun.sleep(40);
                expect((await use('send_message', { to: 'Wheel', text: 'The bore of wheel touches the axle. Make it 20.4 mm.' })).text).toContain(
                    'was done and is now working on it',
                );
                await rest('One problem, sent to Wheel');
            },
        });

        await lead('delegate', { tasks: [task('Wheel', 'modeler', ['wheel']), task('Review', 'reviewer')] });

        let text = '';

        while (!text.includes('Everyone is done')) text += (await lead('wait_for_team')).text;

        expect(woken[0]).toContain('Review to you: The bore of wheel touches the axle.');
        expect(text).toContain('Bore is 20.4 mm now');
        expect(member('Wheel')?.status).toBe('done');
        expect(
            log()
                .filter((entry) => entry.actor === 'Wheel' && entry.kind === 'stage')
                .map((entry) => entry.text),
        ).toEqual(['Build Wheel', 'Done', 'Back to work', 'Done']);

        await team.close();
        // The end of the run ends its rest without another message.
        expect(woken[1]).toBeUndefined();
    });

    test('two agents cannot keep each other busy forever', async () => {

        let turns = 0;

        const thank =
            (other: string): Script =>
            async ({ use, rest }) => {

                do {

                    turns++;
                    await use('send_message', { to: other, text: 'Thank you' });
                } while (await rest('Done'));
            };

        const { team, lead, member } = setup({ A: thank('B'), B: thank('A') });

        await lead('delegate', { tasks: [task('A'), task('B')] });

        while (!(await lead('wait_for_team')).text.includes('Everyone is done'));

        expect(turns).toBeLessThanOrEqual(2 * (MAX_RETURNS + 1));
        expect([member('A')?.status, member('B')?.status]).toEqual(['done', 'done']);
        await team.close();
    });

    test('a change to a part of somebody else is pointed out to its owner', async () => {

        let news = '';

        const { team, lead } = setup({
            Wheel: async ({ news: read, rest }) => {

                while (!news) {

                    await Bun.sleep(3);
                    news = read();
                }

                await rest('Done');
            },
        });

        await lead('delegate', { tasks: [task('Wheel', 'modeler', ['wheel'])] });
        await lead('apply_edits', { summary: 'Shorten everything', parts: ['axle', 'wheel'] });
        await lead('wait_for_team');
        expect(news).toContain('- Lead: Shorten everything (parts: axle, wheel). This touched your wheel, so check it.');
        await team.close();
    });

    test('the lead cannot leave while others work, and ends once it has read everything', async () => {

        const { team, lead } = setup({
            Wheel: async ({ rest }) => {

                await Bun.sleep(30);
                await rest('Wheel fits');
            },
        });

        await lead('delegate', { tasks: [task('Wheel')] });

        expect(await team.standby(current.signal)).toContain('Wheel is done. Report: Wheel fits');
        expect(await team.standby(current.signal)).toBeUndefined();
        await team.close();
    });

    test('a message from the user ends the waiting of the lead and nobody else is disturbed', async () => {

        let called = false;

        const { team, lead, member } = setup(
            {
                Wheels: async ({ stopped }) => {

                    await stopped;
                },
            },
            { called: () => called },
        );

        await lead('delegate', { tasks: [task('Wheels')] });

        for (const wait of [() => lead('wait_for_team'), () => lead('ask_teammate', { to: 'Wheels', question: 'How wide?' })]) {

            called = false;

            const waiting = wait();

            await Bun.sleep(5);
            called = true;
            team.wake();
            expect(await waiting).toMatchObject({ text: expect.stringContaining('The user wrote to you'), detail: 'The user wrote' });
        }

        called = false;

        const resting = team.standby(current.signal);

        await Bun.sleep(5);
        called = true;
        team.wake();
        expect(await resting).toBeUndefined();
        expect(member('Wheels')?.status).toBe('working');
        expect(member('Lead')?.status).toBe('working');
    });

    test('a specialist that hangs or breaks is reported to the lead and cannot be written to', async () => {

        const { team, lead, member } = setup(
            {
                Slow: async ({ stopped }) => stopped,
                Broken: async () => {

                    throw new Error('Provider down');
                },
                Short: async () => {},
            },
            { limits: { workMs: 60 } },
        );

        await lead('delegate', { tasks: [task('Slow'), task('Broken'), task('Short')] });

        let text = '';

        while (!text.includes('Everyone is done')) text += (await lead('wait_for_team')).text;

        expect(text).toContain('Slow ran out of time');
        expect(text).toContain('Broken failed');
        expect(text).toContain('Short is done. Report: none');
        expect([member('Slow')?.status, member('Broken')?.status, member('Short')?.status]).toEqual(['stopped', 'failed', 'done']);

        for (const name of ['Slow', 'Broken', 'Short']) expect((await lead('send_message', { to: name, text: 'Hello' })).text).toContain('will not read this');
        await team.close();
    });

    test('limits, names and unknown receivers are refused with a reason', async () => {

        const idle: Script = async ({ rest }) => void (await rest('Done'));

        const { team, lead } = setup({ A: async ({ stopped }) => stopped, B: idle, C: idle, D: idle, E: idle, F: idle, G: idle });

        expect((await lead('wait_for_team')).isError).toBe(true);
        expect((await lead('send_message', { text: 'Hi' })).isError).toBe(true);
        expect((await lead('delegate', { tasks: [task('lead')] })).text).toContain('its own name');
        expect((await lead('delegate', { tasks: [task('A'), task('a')] })).text).toContain('its own name');
        expect((await lead('delegate', { tasks: [{ name: 'A' }] })).text).toContain('INVALID_JSON');

        await lead('delegate', { tasks: [task('A'), task('B'), task('C')] });
        expect((await lead('delegate', { tasks: [task('D')] })).text).toContain('3 can work at the same time');
        expect((await lead('send_message', { to: 'Zoe', text: 'Hi' })).text).toContain('You can write to: A, B, C');

        await Bun.sleep(30);
        await lead('delegate', { tasks: [task('D'), task('E')] });
        await Bun.sleep(30);
        expect((await lead('delegate', { tasks: [task('F'), task('G')] })).text).toContain('6 specialists');
        expect((await team.close()).find((item) => item.name === 'A')?.status).toBe('stopped');
    });

    test('the lead can only bring in the agents of the user, who keep the role, the note and the model the user gave them', async () => {

        const seen: Record<string, { tools: string[]; instructions: string; model?: string }> = {};

        const script =
            (name: string): Script =>
            async ({ tools, instructions, model, rest }) => {

                seen[name] = { tools, instructions, model };
                await rest(name + ' is done');
            };

        const { team, lead, member } = setup(
            { Frame: script('Frame'), Critic: script('Critic') },
            {
                request: { experimentId: 'design', sessionId: 'run', workspace: '/tmp', task: { requirements: 'Build a cart' }, model: 'of-the-lead' },
                chosen: [
                    { name: 'Frame', role: 'modeler', note: 'Use aluminum profiles', model: 'of-the-frame' },
                    { name: 'Critic', role: 'reviewer' },
                ],
            },
        );

        const { inputSchema } = team.tools.find((tool) => tool.name === 'delegate')!;

        const { items } = (inputSchema.properties as { tasks: { items: { properties: Record<string, unknown>; required: string[] } } }).tasks;

        expect(items.properties).toMatchObject({ name: { enum: ['Frame', 'Critic'] } });
        expect(Object.keys(items.properties)).not.toContain('role');
        expect(items.required).not.toContain('role');

        const refused = await lead('delegate', { tasks: [task('Frame'), task('Wheel')] });

        expect(refused.isError).toBe(true);
        expect(refused.text).toContain('Frame, Critic');
        expect(member('Frame')).toBeUndefined();

        // A model that writes the name in its own way or adds a role still gets the agent of the user.
        const { role: _role, ...frame } = task('frame');

        expect((await lead('delegate', { tasks: [frame, task('Critic', 'modeler')] })).text).toContain('Frame, Critic started');
        await lead('wait_for_team');
        await team.close();

        expect([member('Frame')?.role, member('Critic')?.role]).toEqual(['modeler', 'reviewer']);
        expect(seen.Frame.model).toBe('of-the-frame');
        expect(seen.Critic.model).toBe('of-the-lead');
        expect(seen.Frame.tools).toContain('apply_edits');
        expect(seen.Critic.tools).not.toContain('apply_edits');
        expect(seen.Frame.instructions).toContain('Use aluminum profiles');
        expect(seen.Critic.instructions).not.toContain('Use aluminum profiles');
    });

    test('the lead hears which agents of the user have not started', async () => {

        const done: Script = async ({ rest }) => void (await rest('Done'));

        const { team, lead } = setup(
            { Frame: done, Critic: done },
            {
                chosen: [
                    { name: 'Frame', role: 'modeler' },
                    { name: 'Critic', role: 'reviewer' },
                ],
            },
        );

        expect((await lead('wait_for_team')).isError).toBe(true);
        await lead('delegate', { tasks: [task('Frame')] });
        expect((await lead('wait_for_team')).text).toContain('Not started yet: Critic');
        await lead('delegate', { tasks: [task('Critic')] });
        expect((await lead('wait_for_team')).text).not.toContain('Not started yet');
        await team.close();
    });

    test('the lead is not told to start agents that cannot join or have done their work in an earlier attempt', async () => {

        const chosen: TeamAgent[] = [
            { name: 'Frame', role: 'modeler' },
            { name: 'Critic', role: 'reviewer' },
        ];

        const earlier: TeamMember[] = [
            { name: 'Lead', role: 'lead', task: 'Leads', status: 'done', parts: [], focus: [] },
            { name: 'Critic', role: 'reviewer', task: 'Review it', status: 'done', parts: [], focus: [] },
        ];

        /** The only place goes back, and then another run has it. */
        const full = createSeats(1);

        for (const extra of [{ seats: full }, { earlier }]) {

            const { team, lead } = setup(
                {
                    Frame: async () => {

                        if ('seats' in extra) queueMicrotask(() => setTimeout(() => full.take(1), 5));
                    },
                },
                { chosen, ...extra },
                { ownProcess: true },
            );

            expect((await lead('delegate', { tasks: [task('Frame')] })).isError).toBeUndefined();
            await Bun.sleep(30);
            expect((await lead('wait_for_team')).text).not.toContain('Not started yet');
            await team.close();
        }
    });

    test('teams share the places for specialists, and one that is done keeps its place while its own team needs no other', async () => {

        const seats = createSeats(2);

        const idle: Script = async ({ rest }) => void (await rest('Done'));

        const first = setup({ A: idle }, { seats }, { ownProcess: true });

        const second = setup({ B: idle, C: async () => {} }, { seats }, { ownProcess: true });

        await first.lead('delegate', { tasks: [task('A')] });

        const refused = await second.lead('delegate', { tasks: [task('B'), task('C')] });

        expect(refused.isError).toBe(true);
        expect(refused.text).toBe(
            'This server has no room for C right now. None of these tasks has started. B can start, so call delegate again without C. Whoever is done makes room for the next one, so bring in C then.',
        );
        expect(refused.detail).toBe('The server has no room for C');
        expect(second.shows).toEqual([]);

        expect((await second.lead('delegate', { tasks: [task('C')] })).isError).toBeUndefined();
        expect((await second.lead('delegate', { tasks: [task('B')] })).text).toBe(
            'This server has no room for B right now. Whoever is done makes room for the next one, so bring in B then.',
        );

        // One has left, and one is done and can still be sent back to work.
        await Bun.sleep(30);
        expect(seats.free()).toBe(1);

        await first.team.close();
        await second.team.close();
        expect(seats.free()).toBe(2);
    });

    test('members know each other, and members of an earlier attempt stay on show', async () => {

        let instructions = '';

        const earlier: TeamMember[] = [
            { name: 'Lead', role: 'lead', task: 'Leads', status: 'done', parts: [], focus: [] },
            { name: 'Frame', role: 'modeler', task: 'Build the frame', status: 'done', parts: ['frame'], focus: [] },
        ];

        const { team, lead, shows } = setup(
            {
                Wheel: async (step) => {

                    instructions = step.instructions;
                    await step.rest('Done');
                },
                Review: async ({ rest }) => void (await rest('Done')),
            },
            { earlier },
        );

        await lead('delegate', { tasks: [task('Wheel', 'modeler', ['wheel']), task('Review', 'reviewer')] });

        while (!(await lead('wait_for_team')).text.includes('Everyone is done'));
        expect(instructions).toContain('You are "Wheel". You build geometry');
        expect(instructions).toContain('"Review" (reviewer): Build Review');
        expect(shows.at(-1)!.map((item) => item.name)).toEqual(['Lead', 'Frame', 'Wheel', 'Review']);
        expect((await team.close()).map((item) => item.name)).toEqual(['Lead', 'Frame', 'Wheel', 'Review']);
    });

    test('stopping the run stops everyone', async () => {

        const { team, lead } = setup({ A: async ({ stopped }) => stopped, B: async ({ rest }) => void (await rest('Done').catch(() => {})) });

        await lead('delegate', { tasks: [task('A'), task('B')] });
        await Bun.sleep(20);
        current.abort();
        expect((await team.close()).map((item) => item.status)).toEqual(['stopped', 'stopped', 'done']);
    });
});

describe('command line tools that take turns', () => {

    const program = { ownProcess: true };

    const crew = (...names: string[]): TeamAgent[] => names.map((name) => ({ name, role: name === 'Critic' ? 'reviewer' : name === 'Tester' ? 'tester' : 'modeler' }));

    const done: Script = async ({ rest }) => void (await rest('Done'));

    /** Counts the tools that run at the same time, from the start of each one until it has left. */
    function count() {

        let now = 0;

        let most = 0;

        const watch =
            (script: Script, leaveMs = 0): Script =>
            async (step) => {

                most = Math.max(most, ++now);

                try {

                    await script(step);
                    await Bun.sleep(leaveMs);
                } finally {

                    now--;
                }
            };

        return { watch, now: () => now, most: () => most };
    }

    test('whoever is done leaves for the next one, which starts when that tool is gone', async () => {

        const seats = createSeats(1);

        const { watch, now, most } = count();

        const slow = watch(done, 25);

        const { team, lead, member, stages } = setup({ Frame: slow, Wheel: slow, Critic: slow }, { seats, chosen: crew('Frame', 'Wheel', 'Critic') }, program);

        expect((await lead('delegate', { tasks: [task('Frame')] })).isError).toBeUndefined();
        expect((await lead('wait_for_team')).text).toEndWith(
            'Not started yet: Wheel, Critic. For a new design everyone the user put in the team gets a turn: start the next one with delegate, those who build first, and testers and reviewers once there is something to judge. For a change start those whose work it needs.',
        );

        expect((await lead('delegate', { tasks: [task('Wheel')] })).text).toContain('Wheel started');
        // The place passes on at once, so no other run finds it free in between.
        expect(seats.free()).toBe(0);
        expect(member('Wheel')?.status).toBe('working');
        expect(stages('Wheel')).toEqual([]);
        expect(now()).toBe(1);

        expect((await lead('wait_for_team')).text).toContain('Wheel is done. Report: Done');
        expect((await lead('delegate', { tasks: [task('Critic')] })).isError).toBeUndefined();
        expect((await lead('wait_for_team')).text).toContain('Everyone is done');

        expect(most()).toBe(1);
        expect((await team.close()).map((item) => item.status)).toEqual(['done', 'done', 'done', 'done']);
        expect(now()).toBe(0);
        expect(seats.free()).toBe(1);
    });

    test('one that has left comes back for a message with its task, its report and what was written, and gives way again', async () => {

        const seats = createSeats(1);

        const { watch, most } = count();

        const messages: string[] = [];

        const answers: string[] = [];

        const { team, lead, member, finish, stages, shows } = setup(
            {
                Frame: watch(async ({ message, use, rest }) => {

                    messages.push(message);

                    if (messages.length === 1) return void (await rest('Frame is 3 mm thick'));
                    answers.push((await use('send_message', { to: 'Critic', text: 'It is 4 mm now, look again' })).text);
                    await rest('Frame is 4 mm thick');
                }, 10),
                Critic: watch(async ({ message, use, rest }) => {

                    messages.push(message);

                    if (messages.length > 2) return void (await rest('Good now'));
                    answers.push((await use('send_message', { to: 'Frame', text: 'Make the frame 4 mm thick' })).text);
                    expect(member('Frame')).toMatchObject({ status: 'waiting', doing: 'Waiting for a place' });
                    await rest('One problem, sent to Frame');
                }, 10),
            },
            { seats, chosen: crew('Frame', 'Critic') },
            program,
        );

        await lead('delegate', { tasks: [task('Frame', 'modeler', ['frame'])] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Critic')] });
        await lead('apply_edits', { summary: 'Mark the frame', parts: ['frame'] });

        const heard = await finish();

        // The lead hears of every report and is not told that all are done while one of them still has to come back.
        expect(heard.match(/is done\. Report: [^\n]+/g)).toEqual([
            'is done. Report: One problem, sent to Frame',
            'is done. Report: Frame is 4 mm thick',
            'is done. Report: Good now',
        ]);
        expect(answers).toEqual([
            'Sent. Frame has left to make room for others and comes back for this once you or somebody else is done. So do not wait for it: finish your other work and say in your report what has to be checked again.',
            'Sent. Critic has left to make room for others and comes back for this once you or somebody else is done. So do not wait for it: finish your other work and say in your report what has to be checked again.',
        ]);
        expect(messages).toHaveLength(4);
        expect(messages[2]).toStartWith(
            'Build the Frame\n\nYou did this task before and were done. The files hold the design as it is now, also what others changed since. Look at them first and start nothing over.\nWhen you have fixed what a tester or reviewer asked for, tell that member with send_message, so that it checks again.\nYour report was: Frame is 3 mm thick\n',
        );
        // Also what changed while it was away.
        expect(messages[2]).toContain('- Lead: Mark the frame (parts: frame). This touched your frame, so check it.');
        expect(messages[3]).not.toContain('When you have fixed');
        expect(messages[2]).toContain('Critic to you: Make the frame 4 mm thick');
        // Its own letter from before, and the new one.
        expect(messages[3]).toContain('What you and your team wrote to each other before');
        expect(messages[3]).toContain('- You to Frame: Make the frame 4 mm thick');
        expect(messages[3]).toContain('Frame to you: It is 4 mm now, look again');
        expect(stages('Frame')).toEqual(['Build Frame', 'Done', 'Back to work', 'Done']);
        expect(stages('Critic')).toEqual(['Build Critic', 'Done', 'Back to work', 'Done']);
        expect(shows.at(-1)!.every((item) => item.doing === undefined)).toBe(true);
        expect(most()).toBe(1);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('the lead brings back one that has left, as long as somebody can make room for it', async () => {

        const seats = createSeats(1);

        let visits = 0;

        const { team, lead, member } = setup(
            {
                Frame: async ({ rest }) => {

                    visits++;
                    await rest('Frame is built');
                },
                Wheel: done,
                Critic: async ({ stopped }) => stopped,
            },
            { seats, chosen: crew('Frame', 'Wheel', 'Critic'), limits: { waitMs: 100 } },
            program,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Wheel')] });
        await lead('wait_for_team');

        // Wheel is done and gives its place back to Frame.
        expect((await lead('send_message', { to: 'Frame', text: 'Make it wider' })).text).toBe('Sent. Frame was done and is now working on it.');
        expect(member('Frame')?.status).toBe('working');
        expect((await lead('wait_for_team')).text).toContain('Frame is done. Report: Frame is built');
        expect(visits).toBe(2);

        await lead('delegate', { tasks: [task('Critic')] });
        expect((await lead('send_message', { to: 'Frame', text: 'Even wider' })).text).toBe(
            'Sent. Frame has left to make room for others and comes back for this as soon as there is a place.',
        );
        expect((await lead('wait_for_team')).text).toContain('Still working: Frame (Waiting for a place), Critic');
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('a question to one that has left gets an answer when there is room, and is refused at once when there is none', async () => {

        const seats = createSeats(1);

        const { team, lead, log } = setup(
            {
                Frame: async ({ message, use, rest }) => {

                    if (message.includes('How thick')) await use('send_message', { to: 'Lead', text: '3 mm' });
                    await rest('Done');
                },
                Critic: async ({ use, rest }) => {

                    const refused = await use('ask_teammate', { to: 'Frame', question: 'Which side is up?' });

                    expect(refused.isError).toBe(true);
                    expect(refused.text).toBe(
                        'Frame has left to make room for others and cannot answer now. Go on with a sensible assumption and write it to Frame with send_message, which it reads when it comes back.',
                    );
                    await rest('Done');
                },
            },
            { seats, chosen: crew('Frame', 'Critic') },
            program,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Critic')] });
        await lead('wait_for_team');
        // The question that nobody read is not shown as if it had been asked.
        expect(log().filter((entry) => entry.kind === 'note')).toEqual([]);

        expect((await lead('ask_teammate', { to: 'Frame', question: 'How thick is it?' })).text).toContain('Frame to you: 3 mm');
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('nobody waits for a place that belongs to another run', async () => {

        const seats = createSeats(1);

        const { team, lead, member, finish } = setup({ Frame: done, Wheel: async () => {} }, { seats, chosen: crew('Frame', 'Wheel', 'Critic') }, program);

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Wheel')] });
        await finish();

        // Wheel ended for good, and somebody else was faster.
        expect(seats.free()).toBe(1);
        seats.take(1);

        for (const [tool, input] of [
            ['send_message', { to: 'Frame', text: 'Make it wider' }],
            ['ask_teammate', { to: 'Frame', question: 'How wide is it?' }],
        ] as const)
            expect(await lead(tool, input)).toEqual({ text: 'Frame has left to make room for others and cannot come back now. Do it yourself.', isError: true });

        expect(await lead('delegate', { tasks: [task('Critic')] })).toEqual({
            text: 'This server has no room for Critic right now. Do the work of Critic yourself.',
            isError: true,
            detail: 'The server has no room for Critic',
        });
        expect(member('Frame')?.status).toBe('done');
        expect((await lead('wait_for_team')).text).not.toContain('Not started yet');
        await team.close();
        expect(seats.free()).toBe(0);
    });

    test('a place that another run gives back goes to the one that waits for it, before anybody new starts', async () => {

        for (const next of ['wait_for_team', 'delegate'] as const) {

            const seats = createSeats(2);

            seats.take(1);

            const { team, lead, member, stages } = setup(
                { Frame: done, Wheel: async ({ stopped }) => stopped, Critic: done },
                { seats, chosen: crew('Frame', 'Wheel', 'Critic'), limits: { waitMs: 50 } },
                program,
            );

            await lead('delegate', { tasks: [task('Frame')] });
            await lead('wait_for_team');
            await lead('delegate', { tasks: [task('Wheel')] });
            await lead('send_message', { to: 'Frame', text: 'Make it wider' });
            expect(member('Frame')?.status).toBe('waiting');

            // The other run ends.
            seats.leave();

            if (next === 'delegate') expect((await lead('delegate', { tasks: [task('Critic')] })).text).toStartWith('This server has no room for Critic right now.');
            else expect((await lead('wait_for_team')).text).toContain('Still working: Frame');

            expect(stages('Frame')).toContain('Back to work');
            await team.close();
            expect(seats.free()).toBe(2);
        }
    });

    test('a tool that fails while it leaves does not touch the conversation in which its agent is back', async () => {

        const seats = createSeats(2);

        const { watch, most } = count();

        let visits = 0;

        const other = createAi(
            {
                Frame: watch(async ({ rest }) => {

                    const first = !visits++;

                    await rest('Done');

                    if (!first) return;
                    await Bun.sleep(20);
                    throw new AgentError('The limit of your plan is used up. Try again later.', 'rate_limited');
                }),
            },
            { ...program, name: 'Claude Code' },
        );

        const { team, lead, member, requests, finish, stages } = setup(
            { Axle: done, Critic: done },
            { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }, ...crew('Axle', 'Critic')] },
            program,
        );

        await lead('delegate', { tasks: [task('Frame'), task('Axle')] });
        await finish();
        // Frame gives its place to Critic, and at once gets the one of Axle.
        await lead('delegate', { tasks: [task('Critic')] });
        expect((await lead('send_message', { to: 'Frame', text: 'Make it wider' })).text).toBe('Sent. Frame was done and is now working on it.');
        await finish();
        expect(other.requests).toHaveLength(2);
        expect(requests).toHaveLength(2);
        expect(most()).toBe(1);
        expect(stages('Frame')).toEqual(['Build Frame', 'Done', 'Back to work', 'Done']);
        expect(member('Frame')?.status).toBe('done');
        await team.close();
        expect(seats.free()).toBe(2);
    });

    test('a message that arrives when a tool ends for good is handed to the lead', async () => {

        const passed = 'Frame has stopped before it got to its last messages. Do yourself what it was still asked for: Lead to you: Make it 4 mm';

        // The tool dies while its agent is on call, and takes a moment to clean up.
        const dying = createAi({
            Frame: async ({ rest }) => {

                await rest('Done').catch(() => {});
                await Bun.sleep(30);
            },
        });

        const first = setup({}, { chosen: [{ name: 'Frame', role: 'modeler', ai: dying.provider }] });

        await first.lead('delegate', { tasks: [task('Frame')] });
        await first.finish();
        await dying.provider.cancel(dying.requests[0]!.sessionId);
        expect((await first.lead('send_message', { to: 'Frame', text: 'Make it 4 mm' })).text).toBe('Sent. Frame was done and is now working on it.');
        expect(await first.finish()).toContain(passed);
        expect(dying.requests).toHaveLength(1);
        await first.team.close();

        // It writes its last report when it has been called back as often as it may.
        const closing = Promise.withResolvers<void>();

        const written = Promise.withResolvers<void>();

        const second = setup({
            Frame: async ({ rest }) => {

                for (let turn = 0; turn < MAX_RETURNS; turn++) await rest('Done');
                closing.resolve();
                await written.promise;
                await rest('Done for good');
            },
        });

        await second.lead('delegate', { tasks: [task('Frame')] });

        for (let turn = 0; turn < MAX_RETURNS; turn++) {

            await second.finish();
            await second.lead('send_message', { to: 'Frame', text: 'Again' });
        }

        await closing.promise;
        expect((await second.lead('send_message', { to: 'Frame', text: 'Make it 4 mm' })).text).toBe('Sent.');
        written.resolve();

        const heard = await second.finish();

        expect(heard).toContain(passed);
        expect(heard).toContain('Frame is done. Report: Done for good');
        await second.team.close();
    });

    test('what an agent was called back for is handed to the lead when its AI fails right away', async () => {

        for (const place of ['left', 'on call'] as const) {

            const seats = createSeats(1);

            let visits = 0;

            const { team, lead, finish } = setup(
                {
                    Frame: async ({ rest }) => {

                        if (visits++) throw new AgentError('The limit of your plan is used up. Try again later.', 'rate_limited');
                        await rest('Done');

                        if (place === 'on call') throw new AgentError('The limit of your plan is used up. Try again later.', 'rate_limited');
                    },
                    Critic: async ({ use, rest }) => {

                        await use('send_message', { to: 'Frame', text: 'Make it 4 mm' });
                        await rest('One problem');
                    },
                },
                { seats, chosen: crew('Frame', 'Critic') },
                program,
            );

            await lead('delegate', { tasks: [task('Frame')] });
            await finish();

            if (place === 'left') await lead('delegate', { tasks: [task('Critic')] });
            else await lead('send_message', { to: 'Frame', text: 'Make it 4 mm' });

            const heard = await finish();

            expect(heard).toContain('Frame failed.');
            expect(heard).toContain(
                'Frame has stopped before it got to its last messages. Do yourself what it was still asked for: ' +
                    (place === 'left' ? 'Critic' : 'Lead') +
                    ' to you: Make it 4 mm',
            );
            // It is told once, and never when the agent has worked on it.
            expect(heard.match(/Do yourself/g)).toHaveLength(1);
            await team.close();
            expect(seats.free()).toBe(1);
        }
    });

    test('a question to one that has to wait behind another one is refused at once', async () => {

        const seats = createSeats(2);

        seats.take(1);

        const answer = Promise.withResolvers<string>();

        const ask = Promise.withResolvers<void>();

        const { team, lead, member } = setup(
            {
                Frame: done,
                Wheel: async ({ message, rest, stopped }) => void (message.includes('You did this task before') ? await stopped : await rest('Done')),
                Critic: async ({ use, stopped }) => {

                    await ask.promise;
                    answer.resolve((await use('ask_teammate', { to: 'Frame', question: 'Which side is up?' })).text);
                    await stopped;
                },
            },
            { seats, chosen: crew('Wheel', 'Frame', 'Critic') },
            program,
        );

        for (const name of ['Wheel', 'Frame']) {

            await lead('delegate', { tasks: [task(name)] });
            await lead('wait_for_team');
        }

        await lead('delegate', { tasks: [task('Critic')] });
        await lead('send_message', { to: 'Wheel', text: 'Make it wider' });
        // The other run ends, and Wheel was first.
        seats.leave();
        ask.resolve();
        expect(await answer.promise).toContain('Frame has left to make room for others and cannot answer now.');
        expect([member('Wheel')?.status, member('Frame')?.status]).toEqual(['working', 'done']);
        await team.close();
        expect(seats.free()).toBe(2);
    });

    test('a lead that reads the last report in passing hears who has had no turn', async () => {

        const { team, lead, member } = setup({ Frame: done, Critic: done }, { seats: createSeats(1), chosen: crew('Frame', 'Critic') }, program);

        const settled = async (name: string) => {

            while (member(name)?.status !== 'done') await Bun.sleep(3);
        };

        await lead('delegate', { tasks: [task('Frame')] });
        await settled('Frame');

        const news = team.inbox();

        expect(news).toContain('Frame is done. Report: Done');
        expect(news).toContain('Not started yet: Critic.');
        // It has heard it once, which is enough.
        expect(team.inbox()).toBeUndefined();

        await lead('delegate', { tasks: [task('Critic')] });
        await settled('Critic');
        expect(team.inbox()).not.toContain('Not started yet');
        await team.close();
    });

    test('whoever only waits for a place does not count as working', async () => {

        const seats = createSeats(1);

        const { team, lead, member } = setup(
            { Tester: async ({ stopped }) => stopped },
            {
                seats,
                chosen: [
                    ...['Frame', 'Wheel', 'Axle'].map((name) => ({
                        name,
                        role: 'modeler' as const,
                        ai: createAi({ [name]: name === 'Axle' ? async ({ stopped }) => stopped : done }, program).provider,
                    })),
                    { name: 'Tester', role: 'tester' },
                ],
                limits: { waitMs: 50 },
            },
        );

        for (const name of ['Frame', 'Wheel', 'Axle']) {

            await lead('delegate', { tasks: [task(name)] });

            if (name !== 'Axle') await lead('wait_for_team');
        }

        for (const to of ['Frame', 'Wheel']) await lead('send_message', { to, text: 'Make it wider' });
        expect([member('Frame')?.status, member('Wheel')?.status, member('Axle')?.status]).toEqual(['waiting', 'waiting', 'working']);

        // It has an API key, so it needs no place.
        expect((await lead('wait_for_team')).text).toContain('Not started yet: Tester.');
        expect((await lead('delegate', { tasks: [task('Tester')] })).text).toStartWith('Tester started');
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('close to the end of the run nobody comes back, and the lead hears what is left to do', async () => {

        const seats = createSeats(1);

        const written = Promise.withResolvers<void>();

        const refused = Promise.withResolvers<string>();

        const { team, lead, member, requests } = setup(
            {
                Frame: done,
                Critic: async ({ news, use, rest }) => {

                    await use('send_message', { to: 'Frame', text: 'Make the frame 4 mm thick' });
                    written.resolve();

                    while (!news().includes('The run ends soon')) await Bun.sleep(3);
                    refused.resolve((await use('send_message', { to: 'Frame', text: 'And round its edges' })).text);
                    await rest('One problem');
                },
            },
            { seats, chosen: crew('Frame', 'Critic') },
            program,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Critic')] });
        await written.promise;
        expect(member('Frame')?.status).toBe('waiting');
        team.hurry();
        expect(member('Frame')?.status).toBe('done');
        expect((await lead('wait_for_team')).text).toContain(
            'Frame left to make room for others and cannot come back. Do yourself what it was still asked for: Critic to you: Make the frame 4 mm thick',
        );
        expect(await refused.promise).toBe('Frame has left to make room for others and cannot come back now. Tell Lead what is left to do.');
        expect((await lead('wait_for_team')).text).toContain('Everyone is done');
        expect(requests).toHaveLength(2);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('the end of the team or of the run finds nobody who starts late, and every place is free again', async () => {

        for (const end of ['close', 'abort'] as const) {

            const seats = createSeats(1);

            const { watch, now } = count();

            const { team, lead, requests } = setup(
                {
                    Frame: watch(done, 30),
                    Critic: watch(async ({ use, stopped }) => {

                        await use('send_message', { to: 'Frame', text: 'Make it wider' });
                        await stopped;
                    }),
                    Wheel: done,
                },
                { seats, chosen: crew('Frame', 'Critic', 'Wheel') },
                program,
            );

            // Frame still leaves when the team ends, so Critic has not begun.
            await lead('delegate', { tasks: [task('Frame')] });
            await lead('wait_for_team');
            await lead('delegate', { tasks: [task('Critic')] });

            if (end === 'abort') current.abort();

            expect((await team.close()).map((item) => item.status)).toEqual([end === 'abort' ? 'stopped' : 'done', 'done', 'stopped']);
            expect(requests).toHaveLength(1);
            expect(now()).toBe(0);
            expect(seats.free()).toBe(1);
        }
    });

    test('one that still waits for a place when the team ends does not start', async () => {

        const seats = createSeats(1);

        const { team, lead, requests, member } = setup(
            {
                Frame: done,
                Critic: async ({ use, stopped }) => {

                    await use('send_message', { to: 'Frame', text: 'Make it wider' });
                    await stopped;
                },
            },
            { seats, chosen: crew('Frame', 'Critic') },
            program,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Critic')] });

        while (member('Frame')?.status !== 'waiting') await Bun.sleep(3);
        expect((await team.close()).map((item) => item.status)).toEqual(['done', 'stopped', 'stopped']);
        expect(requests).toHaveLength(2);
        expect(seats.free()).toBe(1);
    });

    test('whoever judged leaves before whoever built, because work goes back to the builder', async () => {

        const seats = createSeats(2);

        const { team, lead, requests, finish } = setup(
            {
                Frame: async ({ rest }) => {

                    await rest('Done');
                    await rest('Wider now');
                },
                Tester: done,
                Critic: async ({ use, rest }) => {

                    expect((await use('send_message', { to: 'Frame', text: 'Make it wider' })).text).toContain('was done and is now working on it');
                    await rest('Sent to Frame');
                },
            },
            { seats, chosen: crew('Frame', 'Tester', 'Critic') },
            program,
        );

        await lead('delegate', { tasks: [task('Frame'), task('Tester')] });
        await finish();
        await lead('delegate', { tasks: [task('Critic')] });
        expect(await finish()).toContain('Frame is done. Report: Wider now');
        // Frame went on in the conversation it had.
        expect(requests).toHaveLength(3);
        await team.close();
        expect(seats.free()).toBe(2);
    });

    test('two that send each other back to work come to an end', async () => {

        const seats = createSeats(1);

        const { watch, most } = count();

        const pester =
            (other: string): Script =>
            async ({ use, rest }) => {

                await use('send_message', { to: other, text: 'Again' });
                await rest('Sent');
            };

        const { team, lead, requests, finish } = setup({ Frame: watch(pester('Critic')), Critic: watch(pester('Frame')) }, { seats, chosen: crew('Frame', 'Critic') }, program);

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('wait_for_team');
        await lead('delegate', { tasks: [task('Critic')] });
        await finish();
        expect(requests.length).toBeLessThanOrEqual(2 * (MAX_RETURNS + 1));
        expect(requests.length).toBeGreaterThan(MAX_RETURNS);
        expect(most()).toBe(1);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('the lead knows beforehand how many can work at a time', () => {

        // Other runs, the planner and the sketch have all places at the moment, which says nothing about later.
        const about = (programs: number, chosen: TeamAgent[] | undefined, abilities: Partial<AgentProvider>) =>
            setup({}, { seats: createSeats(0), programs, chosen }, abilities).team.tools.find((tool) => tool.name === 'delegate')!.description;

        expect(about(1, crew('Frame', 'Critic'), program)).toContain(
            'This server has room for 1 of them at a time. Start no more than that at once, and the next one when somebody is done, who then makes room.',
        );
        expect(about(2, undefined, program)).toContain('This server has room for 2 of them at a time.');

        for (const roomy of [about(3, undefined, program), about(2, crew('Frame', 'Critic'), program), about(0, undefined, {}), about(0, crew('Frame', 'Critic'), {})])
            expect(roomy).not.toContain('This server');
    });
});

describe('a team on several AIs', () => {

    const done: Script = async ({ rest }) => void (await rest('Done'));

    const untilStopped: Script = async ({ stopped }) => stopped;

    const request = { experimentId: 'design', sessionId: 'run', workspace: '/tmp', task: { requirements: 'Build a cart' }, model: 'big' };

    const grok = {
        name: 'Grok Build',
        models: [
            { id: 'normal', label: 'Grok Normal', detail: '' },
            { id: 'big', label: 'Grok Big', detail: '' },
        ],
    };

    const claude = {
        name: 'Claude Code',
        models: [
            { id: 'opus', label: 'Opus', detail: '' },
            { id: 'sonnet', label: 'Sonnet', detail: '' },
        ],
    };

    const NO_CREDIT = new AgentError('The limit of your plan is used up. Try again later.', 'rate_limited');

    /** Works a moment and then has an AI that stops answering. */
    const failing =
        (error: Error = NO_CREDIT): Script =>
        async () => {

            await Bun.sleep(10);
            throw error;
        };

    test('each agent uses its own AI and model, hears nothing of the model of the lead, and is stopped on its own AI', async () => {

        const other = createAi({ Frame: untilStopped, Wheel: untilStopped });

        const { team, lead, requests, cancelled } = setup(
            { Axle: untilStopped },
            {
                request,
                chosen: [
                    { name: 'Frame', role: 'modeler', provider: 'claude-code', model: 'sonnet', ai: other.provider },
                    { name: 'Wheel', role: 'modeler', provider: 'claude-code', ai: other.provider },
                    { name: 'Axle', role: 'modeler' },
                ],
            },
        );

        await lead('delegate', { tasks: [task('Frame'), task('Wheel'), task('Axle')] });
        await Bun.sleep(10);

        expect(other.requests.map(({ model }) => model)).toEqual(['sonnet', undefined]);
        expect(requests.map(({ model }) => model)).toEqual(['big']);

        current.abort();
        expect((await team.close()).map((item) => item.status)).toEqual(['stopped', 'stopped', 'stopped', 'stopped']);
        expect(other.cancelled).toEqual(other.requests.map(({ sessionId }) => sessionId));
        expect(cancelled).toEqual(requests.map(({ sessionId }) => sessionId));
    });

    test('only an agent that is a program takes a place, whatever the lead runs on', async () => {

        for (const [leads, own, taken] of [
            [true, false, 0],
            [false, true, 1],
            [true, true, 1],
            [false, false, 0],
        ] as const) {

            const seats = createSeats(3);

            const other = createAi({ Frame: done }, { ownProcess: own });

            const { team, lead, finish } = setup({}, { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] }, { ownProcess: leads });

            expect((await lead('delegate', { tasks: [task('Frame')] })).isError).toBeUndefined();
            expect(team.hasProgram()).toBe(own);
            expect(3 - seats.free()).toBe(taken);
            await finish();
            // Whoever is done stays on call, and so does its program.
            expect(team.hasProgram()).toBe(false);
            expect(3 - seats.free()).toBe(taken);
            await team.close();
            expect(seats.free()).toBe(3);
        }
    });

    test('the lead hears who finds no place, and that the others can start', async () => {

        const seats = createSeats(1);

        const other = createAi({ Frame: done, Wheel: done, Critic: done }, { ownProcess: true });

        const { team, lead, shows } = setup(
            { Axle: done },
            {
                seats,
                chosen: [
                    { name: 'Frame', role: 'modeler', ai: other.provider },
                    { name: 'Wheel', role: 'modeler', ai: other.provider },
                    { name: 'Axle', role: 'modeler' },
                    { name: 'Critic', role: 'reviewer', ai: other.provider },
                    { name: 'Tester', role: 'tester' },
                ],
            },
        );

        const refused = await lead('delegate', { tasks: [task('Frame'), task('Wheel'), task('Axle')] });

        expect(refused).toEqual({
            text: 'This server has no room for Wheel right now. None of these tasks has started. Frame, Axle can start, so call delegate again without Wheel. Whoever is done makes room for the next one, so bring in Wheel then.',
            isError: true,
            detail: 'The server has no room for Wheel',
        });
        expect(shows).toEqual([]);
        expect(seats.free()).toBe(1);

        expect((await lead('delegate', { tasks: [task('Frame'), task('Axle')] })).text).toContain('Frame, Axle started');
        expect(seats.free()).toBe(0);

        // Frame is done, so there is room for everyone who is not here yet.
        await lead('wait_for_team');
        expect((await lead('wait_for_team')).text).toContain('Not started yet: Wheel, Critic, Tester.');
        expect((await lead('delegate', { tasks: [task('Critic')] })).isError).toBeUndefined();
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('the AI of the lead takes the role over when another one stops working, with everything it has to know', async () => {

        let handed = '';

        let unread = '';

        const heard = Promise.withResolvers<void>();

        const written = Promise.withResolvers<void>();

        const other = createAi(
            {
                Frame: async ({ news, say, use }) => {

                    let letter = '';

                    while (!letter) {

                        await Bun.sleep(3);
                        letter = news();
                    }

                    await use('apply_edits', { summary: 'Add the frame', parts: ['frame'] });
                    await use('send_message', { to: 'Lead', text: 'The bores are next.' });
                    say('The frame stands, the bores are missing');
                    heard.resolve();
                    await written.promise;
                    // What it said is on its way to the team.
                    await Bun.sleep(20);
                    throw NO_CREDIT;
                },
            },
            claude,
        );

        const { team, lead, stages, finish, shows, requests } = setup(
            {
                Frame: async ({ message, news, rest, use }) => {

                    handed = message;
                    unread = news();
                    await use('apply_edits', { summary: 'Add the bores', parts: ['frame'] });
                    await rest('Bores are 8.4 mm');
                },
            },
            { request, chosen: [{ name: 'Frame', role: 'modeler', note: 'Use aluminum', model: 'sonnet', ai: other.provider }] },
            grok,
        );

        await lead('delegate', { tasks: [task('Frame', 'modeler', ['frame'])] });
        await lead('send_message', { to: 'Frame', text: 'The bolts are M8.' });
        // This one arrives after its last step.
        await heard.promise;
        await lead('send_message', { to: 'Frame', text: 'Round the edges.' });
        written.resolve();

        const text = await finish();

        expect(text).toContain('Frame is done. Report: Bores are 8.4 mm');
        expect(text).not.toContain('failed');
        expect(stages('Frame')).toEqual([
            'Build Frame',
            'Claude Code stopped working: The limit of your plan is used up. Try again later. Grok Build goes on with this task.',
            'Done',
        ]);

        expect(handed).toStartWith('Build the Frame\n');
        expect(handed).toContain('Another AI worked on this until now and stopped midway.');
        expect(handed).toContain('start nothing over');
        expect(handed).toContain('The last it said: The frame stands, the bores are missing');
        expect(handed).toContain('- Lead to you: The bolts are M8.');
        expect(handed).toContain('- You to Lead: The bores are next.');
        expect(handed).not.toContain('Round the edges.');
        expect(unread).toContain('Lead to you: Round the edges.');

        const [before] = other.requests;

        const [after] = requests;

        expect(after.model).toBe('big');
        expect(after.sessionId).not.toBe(before.sessionId);
        expect(after.instructions).toBe(before.instructions);
        expect(after.instructions).toContain('Use aluminum');
        expect(after.instructions).toContain('Your parts: frame.');

        const seen = shows.flatMap((members) => members.filter((item) => item.name === 'Frame'));

        expect(seen.map((item) => item.runsOn).filter((ai, index, all) => ai?.name !== all[index - 1]?.name)).toEqual([
            { name: 'Claude Code', model: 'Sonnet' },
            { name: 'Grok Build', model: 'Grok Big' },
        ]);
        expect(seen.some((item) => item.status === 'failed')).toBe(false);
        await team.close();
    });

    test('an AI that takes over before anything was done gets the plain task', async () => {

        const { team, lead, finish, requests } = setup(
            { Frame: done },
            { chosen: [{ name: 'Frame', role: 'modeler', ai: createAi({ Frame: failing() }, claude).provider }] },
            grok,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await finish();
        expect(requests.map(({ message }) => message)).toEqual(['Build the Frame']);
        await team.close();
    });

    test('an AI that takes over knows which question is still open', async () => {

        let handed = '';

        let answer = '';

        const other = createAi(
            {
                Frame: async ({ news, use }) => {

                    while (!news()) await Bun.sleep(3);

                    await use('ask_teammate', { to: 'Lead', question: 'Which bore for the axle?' });

                    // What it writes itself does not push out what it was told.
                    for (let number = 1; number <= 5; number++) await use('send_message', { to: 'Lead', text: 'Note ' + number });

                    throw NO_CREDIT;
                },
            },
            claude,
        );

        const { team, lead, finish, requests } = setup(
            {
                Frame: async ({ message, news, rest }) => {

                    handed = message;

                    while (!answer) {

                        await Bun.sleep(3);
                        answer = news();
                    }

                    await rest('Bore is 8.4 mm');
                },
            },
            { limits: { answerMs: 20 }, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] },
            grok,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await lead('send_message', { to: 'Frame', text: 'The bolts are M8.' });

        while (!requests.length) await Bun.sleep(3);

        await lead('send_message', { to: 'Frame', text: '8.4 mm.' });
        await finish();
        expect(handed).toContain('- Lead to you: The bolts are M8.\n- You asked Lead: Which bore for the axle?\n- You to Lead: Note 1');
        expect(answer).toContain('Lead to you: 8.4 mm.');
        await team.close();
    });

    test('an agent that is woken after the run was told to end hears it too', async () => {

        let read: string | undefined;

        const { team, lead, finish } = setup({
            Frame: async ({ rest }) => {

                read = await rest('Frame is built');
            },
        });

        await lead('delegate', { tasks: [task('Frame')] });
        await finish();
        team.hurry();
        await lead('send_message', { to: 'Frame', text: 'Fix the bore.' });
        await finish();
        expect(read).toContain('Lead to you: Fix the bore.');
        expect(read).toContain('The run ends soon.');
        await team.close();
    });

    test('nobody takes over once the run comes to its end, and the lead finishes the task', async () => {

        const { promise: ended, resolve: end } = Promise.withResolvers<void>();

        const other = createAi(
            {
                Frame: async () => {

                    await ended;
                    throw NO_CREDIT;
                },
            },
            claude,
        );

        const { team, lead, finish, stages, requests } = setup({ Frame: done }, { chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] }, grok);

        await lead('delegate', { tasks: [task('Frame')] });
        team.hurry();
        end();
        expect(await finish()).toContain('Frame failed. Its changes that build are in the files. Finish its task yourself');
        expect(stages('Frame').at(-1)).toBe('Could not finish. Its changes that build are kept. The limit of your plan is used up. Try again later.');
        expect(requests).toEqual([]);
        await team.close();
    });

    test('an agent that is sent back to work after its AI has used up its limit goes on with the AI of the lead', async () => {

        let handed = '';

        const other = createAi(
            {
                Frame: async ({ rest }) => {

                    await rest('Frame is built');
                    throw NO_CREDIT;
                },
            },
            claude,
        );

        const { team, lead, finish } = setup(
            {
                Frame: async ({ message, rest }) => {

                    handed = message;
                    await rest('Bore is 20.4 mm now');
                },
            },
            { chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] },
            grok,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        expect(await finish()).toContain('Frame is built');
        await lead('send_message', { to: 'Frame', text: 'Make the bore 20.4 mm.' });
        expect(await finish()).toContain('Bore is 20.4 mm now');
        expect(handed).toContain('The last it said: Frame is built');
        expect(handed).toContain('- Lead to you: Make the bore 20.4 mm.');
        await team.close();
    });

    test('an AI that fails after its work is done changes nothing', async () => {

        const other = createAi({ Frame: failing() }, claude);

        const broken = { ...other.provider };

        // Its program ends while it waits for more work.
        broken.run = async function* (input, _tools, { standby } = {}) {

            yield {
                type: 'agent.message',
                eventId: crypto.randomUUID(),
                timestamp: new Date().toISOString(),
                experimentId: input.experimentId,
                sessionId: input.sessionId,
                message: 'Frame is built',
            };
            await Promise.race([standby!(new AbortController().signal), Bun.sleep(20)]);
            throw NO_CREDIT;
        };

        const { team, lead, finish, stages, requests, member } = setup({}, { chosen: [{ name: 'Frame', role: 'modeler', ai: broken }] }, grok);

        await lead('delegate', { tasks: [task('Frame')] });
        expect(await finish()).toContain('Frame is done. Report: Frame is built');
        await Bun.sleep(30);
        expect(stages('Frame')).toEqual(['Build Frame', 'Done']);
        expect(requests).toEqual([]);
        expect(member('Frame')?.status).toBe('done');
        expect((await lead('send_message', { to: 'Frame', text: 'Hello' })).text).toContain('will not read this');
        await team.close();
    });

    test('an AI that takes over keeps, takes or gives back the place of a program', async () => {

        for (const [leads, own, taken] of [
            [true, true, 1],
            [true, false, 1],
            [false, true, 0],
            [false, false, 0],
        ] as const) {

            const seats = createSeats(1);

            let used = -1;

            const other = createAi({ Frame: failing() }, { ...claude, ownProcess: own });

            const { team, lead, finish, stages } = setup(
                {
                    Frame: async ({ rest }) => {

                        used = 1 - seats.free();
                        await rest('Done');
                    },
                },
                { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] },
                { ...grok, ownProcess: leads },
            );

            await lead('delegate', { tasks: [task('Frame')] });
            await finish();
            expect(stages('Frame')).toContain('Claude Code stopped working: The limit of your plan is used up. Try again later. Grok Build goes on with this task.');
            expect(used).toBe(taken);
            await team.close();
            expect(seats.free()).toBe(1);
        }
    });

    test('an AI that takes over finds the place of one that is done, once that tool has left', async () => {

        const seats = createSeats(1);

        const order: string[] = [];

        const other = createAi({ Frame: failing() }, claude);

        const { team, lead, finish, member } = setup(
            {
                Axle: async ({ rest }) => {

                    await rest('Done');
                    await Bun.sleep(20);
                    order.push('Axle left');
                },
                Frame: async ({ rest }) => {

                    order.push('Frame started');
                    await rest('Frame is built');
                },
            },
            {
                seats,
                chosen: [
                    { name: 'Axle', role: 'modeler' },
                    { name: 'Frame', role: 'modeler', ai: other.provider },
                ],
            },
            { ...grok, ownProcess: true },
        );

        await lead('delegate', { tasks: [task('Axle')] });
        await finish();
        await lead('delegate', { tasks: [task('Frame')] });
        expect(await finish()).toContain('Frame is done. Report: Frame is built');
        expect(order).toEqual(['Axle left', 'Frame started']);
        expect(member('Axle')?.status).toBe('done');
        expect(seats.free()).toBe(0);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('a place that is given back goes to the one that waits for it, and what it was asked for survives another failure', async () => {

        const seats = createSeats(1);

        const messages: string[] = [];

        let visits = 0;

        const other = createAi(
            {
                Frame: async ({ rest }) => {

                    if (++visits === 2) throw NO_CREDIT;
                    await rest('Frame is 3 mm thick');
                },
                Critic: async ({ use }) => {

                    await use('send_message', { to: 'Frame', text: 'Make the frame 4 mm thick' });
                    throw NO_CREDIT;
                },
            },
            { ...claude, ownProcess: true },
        );

        // The lead has an API key, so whoever goes on with its AI needs no place.
        const { team, lead, finish, stages } = setup(
            {
                Frame: async ({ message, rest }) => {

                    messages.push(message);
                    await rest('Frame is 4 mm thick');
                },
                Critic: done,
            },
            {
                seats,
                chosen: [
                    { name: 'Frame', role: 'modeler', ai: other.provider },
                    { name: 'Critic', role: 'reviewer', ai: other.provider },
                ],
            },
            grok,
        );

        await lead('delegate', { tasks: [task('Frame')] });
        await finish();
        await lead('delegate', { tasks: [task('Critic')] });
        expect(await finish()).toContain('Frame is done. Report: Frame is 4 mm thick');
        expect(stages('Frame')).toEqual([
            'Build Frame',
            'Done',
            'Back to work',
            'Claude Code stopped working: The limit of your plan is used up. Try again later. Grok Build goes on with this task.',
            'Done',
        ]);
        expect(messages).toEqual([expect.stringContaining('Critic to you: Make the frame 4 mm thick')]);
        expect(messages[0]).toContain('The last it said: Frame is 3 mm thick');
        expect(seats.free()).toBe(1);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('without a free place for the AI of the lead the agent fails with the reason, and the lead finishes the task', async () => {

        const seats = createSeats(1);

        // The run itself.
        seats.take(1);

        const other = createAi({ Frame: failing() }, claude);

        const { team, lead, finish, stages, member, requests } = setup(
            {},
            { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] },
            { ...grok, ownProcess: true },
        );

        await lead('delegate', { tasks: [task('Frame')] });
        expect(await finish()).toContain('Frame failed. Its changes that build are in the files. Finish its task yourself or give it to someone else.');
        expect(stages('Frame')).toEqual(['Build Frame', 'Could not finish. Its changes that build are kept. The limit of your plan is used up. Try again later.']);
        expect(member('Frame')).toMatchObject({ status: 'failed', runsOn: { name: 'Claude Code' } });
        expect(requests).toEqual([]);
        await team.close();
        expect(seats.free()).toBe(0);
    });

    test('when the AI of the lead fails as well, the agent fails', async () => {

        const seats = createSeats(1);

        const other = createAi({ Frame: failing(new AgentError('Not signed in')) }, { ownProcess: true });

        const { team, lead, finish, stages, member } = setup(
            { Frame: failing(new AgentError('No credit is left.')) },
            { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] },
            { ownProcess: true },
        );

        await lead('delegate', { tasks: [task('Frame')] });
        expect(await finish()).toContain('Frame failed.');
        // Neither of them has a name, and the first reason has no full stop.
        expect(stages('Frame')).toEqual([
            'Build Frame',
            'Its AI stopped working: Not signed in. The AI of the lead goes on with this task.',
            'Could not finish. Its changes that build are kept. No credit is left.',
        ]);
        expect(member('Frame')?.status).toBe('failed');
        expect(seats.free()).toBe(1);
        await team.close();
        expect(seats.free()).toBe(1);
    });

    test('nobody takes over after another error, the own time limit, the end of the team or a stop by the user', async () => {

        /** Like a command line tool that is told to stop and then complains. */
        const complaining: Script = async ({ stopped }) => {

            await stopped;
            throw NO_CREDIT;
        };

        const plain = setup({}, { chosen: [{ name: 'Frame', role: 'modeler', ai: createAi({ Frame: failing(new Error('Bug')) }, claude).provider }] }, grok);

        await plain.lead('delegate', { tasks: [task('Frame')] });
        await plain.finish();
        expect(plain.stages('Frame')).toEqual(['Build Frame', 'Could not finish. Its changes that build are kept.']);
        expect(plain.requests).toEqual([]);

        const chosen = [{ name: 'Frame', role: 'modeler' as const, ai: createAi({ Frame: complaining }, { ...claude, ownProcess: true }).provider }];

        const seats = createSeats(1);

        const slow = setup({}, { seats, chosen, limits: { workMs: 30 } }, grok);

        await slow.lead('delegate', { tasks: [task('Frame')] });
        await slow.finish();
        expect(slow.stages('Frame')).toEqual(['Build Frame', 'Ran out of time. Its changes that build are kept.']);
        expect(slow.requests).toEqual([]);
        expect(seats.free()).toBe(1);

        for (const stop of [() => {}, () => current.abort()]) {

            const ended = setup({}, { seats, chosen }, grok);

            await ended.lead('delegate', { tasks: [task('Frame')] });
            expect(seats.free()).toBe(0);
            await Bun.sleep(10);
            stop();
            expect((await ended.team.close()).at(-1)?.status).toBe('stopped');
            expect(ended.requests).toEqual([]);
            expect(seats.free()).toBe(1);
        }
    });

    test('an AI that took over gets its own time and is stopped with the run', async () => {

        const seats = createSeats(1);

        const late: Script = async () => {

            await Bun.sleep(100);
            throw NO_CREDIT;
        };

        const other = createAi({ Frame: late }, { ownProcess: true });

        const slow = setup({ Frame: untilStopped }, { seats, limits: { workMs: 300 }, chosen: [{ name: 'Frame', role: 'modeler', ai: other.provider }] });

        const started = performance.now();

        await slow.lead('delegate', { tasks: [task('Frame')] });
        await slow.finish();
        expect(performance.now() - started).toBeGreaterThan(350);
        expect(slow.stages('Frame').at(-1)).toBe('Ran out of time. Its changes that build are kept.');

        const stopped = setup({ Frame: untilStopped }, { seats, chosen: [{ name: 'Frame', role: 'modeler', ai: createAi({ Frame: failing() }).provider }] }, { ownProcess: true });

        await stopped.lead('delegate', { tasks: [task('Frame')] });
        await Bun.sleep(40);
        expect(seats.free()).toBe(0);
        current.abort();
        expect((await stopped.team.close()).at(-1)?.status).toBe('stopped');
        expect(stopped.cancelled).toEqual(stopped.requests.map(({ sessionId }) => sessionId));
        expect(seats.free()).toBe(1);
    });

    test('everybody shows what it runs on once an agent runs on another AI, and nobody does otherwise', async () => {

        const other = createAi({ Frame: done, Wheel: done }, claude);

        const mixed = setup(
            { Axle: done },
            {
                request,
                chosen: [
                    { name: 'Frame', role: 'modeler', model: 'sonnet', ai: other.provider },
                    { name: 'Wheel', role: 'modeler', ai: other.provider },
                    { name: 'Axle', role: 'modeler', model: 'normal' },
                ],
            },
            grok,
        );

        await mixed.lead('delegate', { tasks: [task('Frame'), task('Wheel'), task('Axle')] });
        expect(mixed.shows[0].map(({ name, runsOn }) => [name, runsOn?.name, runsOn?.model])).toEqual([
            ['Lead', 'Grok Build', 'Grok Big'],
            ['Frame', 'Claude Code', 'Sonnet'],
            ['Wheel', 'Claude Code', 'Opus'],
            ['Axle', 'Grok Build', 'Grok Normal'],
        ]);
        await mixed.team.close();

        // Pinned to the AI of the lead, which is no other one.
        const single = setup({ Axle: done }, { chosen: [{ name: 'Axle', role: 'modeler', provider: 'grok-build', model: 'normal' }] }, grok);

        await single.lead('delegate', { tasks: [task('Axle')] });
        expect(single.shows[0].every((item) => !('runsOn' in item))).toBe(true);
        await single.team.close();

        const nameless = setup({}, { chosen: [{ name: 'Frame', role: 'modeler', ai: createAi({ Frame: done }).provider }] }, { name: 'Grok Build' });

        await nameless.lead('delegate', { tasks: [task('Frame')] });
        expect(nameless.shows[0].map(({ runsOn }) => runsOn)).toEqual([{ name: 'Grok Build' }, undefined]);
        await nameless.team.close();
    });
});
