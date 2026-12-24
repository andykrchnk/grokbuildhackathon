import { afterEach, describe, expect, test } from 'bun:test';

import { $$agent, type AgentProvider, type HostTool, type RunOptions } from '@repo/agent';
import { recordActivity, type ActivityEntry, type AgentEvent, type AgentRequest, type TeamAgent, type TeamMember } from '@repo/types';

import { createSeats, createTeam, MAX_RETURNS, type TeamHost } from './team.ts';

type Script = (step: {
    use: (tool: string, input?: unknown) => Promise<{ text: string; isError?: boolean }>;
    /** What arrives with the results of a step. */
    news: () => string;
    /** Ends the turn; resolves with the message that woke the agent, or nothing when the team ended. */
    rest: (report: string) => Promise<string | undefined>;
    tools: string[];
    instructions: string;
    model?: string;
    stopped: Promise<void>;
}) => Promise<void>;

let current = new AbortController();

afterEach(() => {

    current.abort();
    current = new AbortController();
});

/** A team whose specialists follow scripts, found by their names. */
function setup(scripts: Record<string, Script>, options: Partial<TeamHost> = {}) {

    const events: AgentEvent[] = [];

    const shows: TeamMember[][] = [];

    const stops = new Map<string, () => void>();

    const provider: AgentProvider = {
        hostTools: true,
        async *run(input: AgentRequest, tools: readonly HostTool[] = [], { inbox, standby }: RunOptions = {}) {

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
                model: input.model,
                stopped: stopped.promise,
                news: () => inbox?.() ?? '',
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

            stops.get(sessionId)?.();
        },
    };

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
        ...options,
    });

    const lead = (tool: string, input: unknown = {}) => team.tools.find((item) => item.name === tool)!.run(input, current.signal);

    const log = () => events.reduce<readonly ActivityEntry[]>(recordActivity, []);

    return { team, lead, events, shows, log, member: (name: string) => shows.at(-1)?.find((item) => item.name === name) };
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

            const { team, lead } = setup({ Frame: async ({ rest }) => void (await rest('Done')) }, { chosen, ...extra });

            expect((await lead('delegate', { tasks: [task('Frame')] })).isError).toBeUndefined();
            expect((await lead('wait_for_team')).text).not.toContain('Not started yet');
            await team.close();
        }
    });

    test('teams share the places for specialists, and a specialist holds its place until it has left', async () => {

        const seats = createSeats(2);

        const idle: Script = async ({ rest }) => void (await rest('Done'));

        const first = setup({ A: idle }, { seats });

        const second = setup({ B: idle, C: async () => {} }, { seats });

        await first.lead('delegate', { tasks: [task('A')] });

        const refused = await second.lead('delegate', { tasks: [task('B'), task('C')] });

        expect(refused.isError).toBe(true);
        expect(refused.text).toContain('room for 1 more specialist right now');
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
