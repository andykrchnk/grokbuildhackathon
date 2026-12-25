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

        for (const extra of [{ seats: createSeats(1) }, { earlier }]) {

            const { team, lead } = setup({ Frame: async ({ rest }) => void (await rest('Done')) }, { chosen, ...extra }, { ownProcess: true });

            expect((await lead('delegate', { tasks: [task('Frame')] })).isError).toBeUndefined();
            expect((await lead('wait_for_team')).text).not.toContain('Not started yet');
            await team.close();
        }
    });

    test('teams share the places for specialists, and a specialist holds its place until it has left', async () => {

        const seats = createSeats(2);

        const idle: Script = async ({ rest }) => void (await rest('Done'));

        const first = setup({ A: idle }, { seats }, { ownProcess: true });

        const second = setup({ B: idle, C: async () => {} }, { seats }, { ownProcess: true });

        await first.lead('delegate', { tasks: [task('A')] });

        const refused = await second.lead('delegate', { tasks: [task('B'), task('C')] });

        expect(refused.isError).toBe(true);
        expect(refused.text).toBe(
            'This server has room for 1 more specialist right now, and one that is done keeps its place. Start fewer, give more work to one that is done with send_message, or do the rest yourself.',
        );
        expect(refused.detail).toBe('The server has room for 1 more specialist');
        expect(second.shows).toEqual([]);

        expect((await second.lead('delegate', { tasks: [task('C')] })).isError).toBeUndefined();
        expect((await second.lead('delegate', { tasks: [task('B')] })).text).toContain('room for no more specialists');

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
            text: 'This server has no room for Wheel right now, and one that is done keeps its place. None of these tasks has started. Frame, Axle can start, so call delegate again without Wheel. Give the work of Wheel to one that is done with send_message, or do it yourself.',
            isError: true,
            detail: 'The server has no room for Wheel',
        });
        expect(shows).toEqual([]);
        expect(seats.free()).toBe(1);

        expect((await lead('delegate', { tasks: [task('Frame'), task('Axle')] })).text).toContain('Frame, Axle started');
        expect(seats.free()).toBe(0);

        // Who would need a place is not worth a mention, the others are.
        expect((await lead('wait_for_team')).text).toContain('Not started yet: Tester.');

        const alone = await lead('delegate', { tasks: [task('Critic')] });

        expect(alone.text).toBe(
            'This server has no room for Critic right now, and one that is done keeps its place. Give the work of Critic to one that is done with send_message, or do it yourself.',
        );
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
