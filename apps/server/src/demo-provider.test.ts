import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$experiment, $$harness, $$stressTest } from '@repo/harness';
import { recordActivity, recordTeam, roundSafety, showSafety, SketchPartZod, type ActivityEntry, type AgentEvent, type ExperimentEvent, type TeamMember } from '@repo/types';

import { createDemoProvider } from './demo-provider.ts';
import { createSessions } from './sessions.ts';

// Runs the whole path without a model: team, tools, CAD compiler, physics, renderer and drafts.
test.skipIf(process.env.CAD_INTEGRATION !== '1')(
    'the demo team builds a rover that drives, with the real compiler and physics',
    async () => {

        const root = await mkdtemp(join(tmpdir(), 'demo-'));

        const target = { root, experimentId: 'rover' };

        const events: ExperimentEvent[] = [];

        const done = Promise.withResolvers<ExperimentEvent>();

        const emit = (event: ExperimentEvent) => {

            events.push(event);

            if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve(event);
        };

        await $$experiment.create(target, { task: { requirements: 'Build a rover' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

        const sandbox = $$harness.createSandbox();

        const sessions = createSessions({ root, emit }, createDemoProvider({ pace: 0 }), sandbox);

        try {

            // As the chat sends it: with a planned test and a visual review.
            await sessions.sendMessage('rover', 'Build a rover', { visualReview: true, autoEvaluate: true, live: true });

            expect(await done.promise).toMatchObject({ type: 'agent.completed', preview: true });

            const design = await $$experiment.preview(target);

            expect(design.parts.map((part) => part.id).sort()).toEqual(['chassis', 'deck', 'head', 'mast', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);

            const team = events.reduce<readonly TeamMember[]>(recordTeam, []);

            expect(team.map((member) => [member.name, member.status])).toEqual([
                ['Lead', 'done'],
                ['Wheels', 'done'],
                ['Mast', 'done'],
                ['Review', 'done'],
            ]);

            const log = events.reduce<readonly ActivityEntry[]>(recordActivity, []);

            expect(log.filter((entry) => entry.kind === 'note').length).toBeGreaterThanOrEqual(5);
            expect(log.filter((entry) => entry.status === 'error')).toEqual([]);

            const saved = await sandbox.compile(await $$experiment.readSource(target), new AbortController().signal);

            expect($$harness.inspectDraft(saved).warnings).toEqual([]);

            const drive = log.findLast((entry) => entry.tool === 'run_simulation');

            expect(drive?.detail).toMatch(/moved up to \d{3,}(\.\d)? mm/);

            const [test, ...others] = await $$stressTest.list(target);

            // Tested on the draft, and still true for the design that was saved in the end.
            expect(others).toEqual([]);
            expect(test).toMatchObject({ partId: 'mast', author: 'agent', stale: false });
            expect(log.findLast((entry) => entry.tool === 'stress_test')).toMatchObject({
                status: 'complete',
                detail: 'Mast · ' + showSafety(test!.figures.safety) + '× safety · 0.039 mm',
            });

            const said = events.map((event) => (event.type === 'agent.message' ? event.message : '')).join('');

            expect(said).toContain('it would take ' + roundSafety(test!.figures.safety) + ' times that');
        } finally {

            await rm(root, { recursive: true, force: true });
        }
    },
    120_000,
);

test('the demo sketches its rover, one part on each line', async () => {

    const lines: string[] = [];

    for await (const event of createDemoProvider({ pace: 0 }).run({
        role: 'sketch',
        experimentId: 'rover',
        sessionId: crypto.randomUUID(),
        workspace: tmpdir(),
        task: { requirements: 'Build a rover' },
        message: 'Build a rover',
        instructions: 'Sketch.',
        previousIterations: [],
    }))
        if (event.type === 'agent.message') lines.push(...event.message.trim().split('\n'));

    // The part IDs of the finished rover, so that every outline makes way for its part.
    expect(lines.map((line) => SketchPartZod.parse(JSON.parse(line)).id)).toEqual(['chassis', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr', 'mast']);
});

test('the demo ends with what leads to a real design in the app', async () => {

    const workspace = await mkdtemp(join(tmpdir(), 'demo-end-'));

    try {

        await writeFile(join(workspace, 'design.ts'), '');
        await writeFile(join(workspace, 'assembly.json'), '');

        const names = ['set_environment', 'apply_edits', 'delegate', 'wait_for_team', 'send_message', 'view_design', 'run_simulation', 'stress_test'];

        const tools = names.map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object' as const, properties: {} },
            run: async () => ({ text: JSON.stringify({ result: 'Holds', safety: 4, deflection: { mm: 0.1 }, doubts: [] }) }),
        }));

        const request = {
            experimentId: 'rover',
            sessionId: 'end',
            model: 'demo',
            workspace,
            task: { requirements: 'Build a rover' },
            message: 'Build a rover',
            instructions: '',
            previousIterations: [],
        };

        let said = '';

        for await (const event of createDemoProvider({ pace: 0 }).run(request, tools, { inbox: () => 'News' })) if (event.type === 'agent.message') said += event.message;

        // Nothing in a file: the button is right there, also on a server whose files nobody can reach.
        expect(said).toContain('press **Demo** below');
        expect(said).not.toMatch(/\.env|API_KEY/);
    } finally {

        await rm(workspace, { recursive: true, force: true });
    }
});

test('the review of a demo change looks at it and leaves it alone', async () => {

    const workspace = await mkdtemp(join(tmpdir(), 'demo-review-'));

    try {

        await writeFile(join(workspace, 'design.ts'), 'export function design() {}');
        await writeFile(join(workspace, 'assembly.json'), JSON.stringify({ parts: [{ id: 'head', material: {} }] }));

        const used: string[] = [];

        const tools = ['view_design', 'apply_edits', 'run_simulation'].map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object' as const, properties: {} },
            run: async () => {

                used.push(name);

                return { text: 'ok' };
            },
        }));

        const request = {
            experimentId: 'rover',
            sessionId: 'review',
            model: 'demo',
            workspace,
            task: { requirements: 'Paint it' },
            message: 'Review',
            instructions: '',
            previousIterations: [],
        };

        const said: AgentEvent[] = [];

        for await (const event of createDemoProvider({ pace: 0 }).run({ ...request, visualReview: true }, tools)) if (event.type === 'agent.message') said.push(event);

        expect(used).toEqual(['view_design']);
        expect(said).toEqual([]);
    } finally {

        await rm(workspace, { recursive: true, force: true });
    }
});

test('the demo suggests work on its rover only when the design is that rover', async () => {

    const { ask } = createDemoProvider({ pace: 0 });

    const titles = async (message: string) => {

        const answer = await ask!({
            system: '',
            message,
            schema: { type: 'object', properties: { suggestions: {} } },
            effort: 'low',
            maxTokens: 4000,
            signal: AbortSignal.timeout(5000),
        });

        return (JSON.parse(answer) as { suggestions: { title: string }[] }).suggestions.map(({ title }) => title);
    };

    expect(await titles('- Chassis: 200 x 40 x 120 mm\n- Mast: 10 x 90 x 10 mm')).toContain('Add wheel suspension');
    expect(await titles('- Base: 90 x 10 x 80 mm\n- Back rest [back_rest]: 90 x 110 x 6 mm')).toEqual(['Change a color']);
});
