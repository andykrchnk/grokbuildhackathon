import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, spyOn, test } from 'bun:test';

import { $$grok, type AgentProvider, type HostTool, type RunOptions } from '@repo/agent';
import { $$experiment, $$harness, teamInstructions, type DesignSandbox } from '@repo/harness';
import {
    recordActivity,
    recordTeam,
    type ActivityEntry,
    type AgentEvent,
    type AgentRequest,
    type ExperimentEvent,
    type MeshData,
    type TeamMember,
    type TestPlan,
} from '@repo/types';

import { createAgentProvider } from './agent-provider.ts';
import { $$designs } from './designs.ts';
import { appRouter, createContext } from './index.ts';
import { createSessions, type GenerationOptions } from './sessions.ts';
import { createFakeDb } from './test-db.ts';

const reference = new URL('../../../examples/wheel/', import.meta.url);

const design = await readFile(new URL('design.ts', reference), 'utf8');

const assembly = await readFile(new URL('assembly.json', reference), 'utf8');

async function setup(script: string, timeoutMs?: number, auth: 'oauth' | 'key' = 'key') {

    const root = await mkdtemp(join(tmpdir(), 'session-test-'));

    const executable = join(root, 'fake-grok');

    await writeFile(executable, '#!/bin/sh\nset -eu\n' + script, { mode: 0o700 });

    const provider =
        auth === 'oauth'
            ? createAgentProvider({ AGENT_PROVIDER: 'grok', GROK_BIN: executable, GROK_LOGIN_HOME: root, GROK_MODEL: 'grok-4.7[fast=true]', GROK_REASONING_EFFORT: 'low' })
            : $$grok.create({ executable, apiKey: 'fixture', timeoutMs });

    const ctx = { ...createContext(root, provider), db: createFakeDb().db };

    const caller = appRouter.createCaller(ctx);

    const experimentId = 'lift';

    const design = await caller.design.create({ name: 'Lift' });

    await $$designs.reserveExperiment({ db: ctx.db, designId: design.id, experimentId });

    await $$experiment.create(
        { ...ctx.store, experimentId },
        {
            task: { requirements: 'Lift a load' },
            environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
            objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
        },
    );

    const events: ExperimentEvent[] = [];

    const done = Promise.withResolvers<void>();

    const ready = Promise.withResolvers<void>();

    ctx.store.emit = (event) => {

        events.push(event);

        if (event.type === 'agent.message') ready.resolve();

        if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve();
    };

    return {
        events,
        done: done.promise,
        ready: ready.promise,
        start: () => caller.agent.sendMessage({ designId: design.id, clientMessageId: crypto.randomUUID(), message: 'Design a lever' }),
        cancel: (sessionId: string) => caller.agent.cancel({ experimentId, sessionId }),
        design: () => readFile(join(root, experimentId, 'workspace/design.ts'), 'utf8'),
        cleanup: () => rm(root, { force: true, recursive: true }),
    };
}

test('headless edits stream public events and persist only successful source', async () => {

    const session = await setup(`
test "$1" = --prompt-file
test "$(basename "$2")" = prompt.txt
grep -q 'Design a lever' "$2"
grep -q 'Lift a load' "$2"
test "$XAI_API_KEY" = fixture
! env | grep -q "^USER="
test ! -e ../objectives.json
echo '{"type":"thought","data":"private"}'
echo '{"type":"tool_call","toolCallId":"id:1","toolName":"Write","rawInput":"private"}'
echo "$4" | grep -q assembly.json
cat > design.ts <<'DESIGN'
${design}
DESIGN
cat > assembly.json <<'ASSEMBLY'
${assembly}
ASSEMBLY
echo '{"type":"tool_call_update","toolCallId":"id:1","status":"completed"}'
echo '{"type":"text","data":"Edited"}'
echo '{"type":"end","stopReason":"end_turn"}'`);

    try {

        await session.start();
        await session.done;
        expect(session.events.map((e) => e.type)).toEqual(['agent.started', 'agent.tool.started', 'agent.tool.completed', 'agent.message', 'agent.completed']);
        expect(JSON.stringify(session.events)).not.toContain('private');
        expect(await session.design()).toContain('function design()');
    } finally {

        await session.cleanup();
    }
});

test('one writer per experiment, matching cancellation and no partial writes', async () => {

    const session = await setup(`echo partial > design.ts
echo '{"type":"text","data":"working"}'
exec sleep 10`);

    try {

        const { sessionId } = await session.start();

        await session.ready;
        await expect(session.start()).rejects.toMatchObject({ code: 'CONFLICT' });
        await expect(session.cancel('other')).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await session.cancel(sessionId);
        await session.done;
        expect(session.events.at(-1)?.type).toBe('agent.cancelled');
        expect(await session.design()).toBe('');
    } finally {

        await session.cleanup();
    }
});

test('enhance rewrites a draft without touching any experiment', async () => {

    const root = await mkdtemp(join(tmpdir(), 'enhance-'));

    const executable = join(root, 'fake-grok');

    await writeFile(executable, `#!/bin/sh\necho '{"type":"text","data":"Design a 300 mm aluminium wheel."}'\necho '{"type":"end","stopReason":"end_turn"}'`, { mode: 0o700 });

    const provider = $$grok.create({ executable, apiKey: 'fixture' });

    const sessions = createSessions(createContext(root, provider).store, provider);

    try {

        expect(await sessions.enhance('make a wheel')).toBe('Design a 300 mm aluminium wheel.');
        expect(sessions.isFull(provider)).toBe(false);
    } finally {

        await rm(root, { force: true, recursive: true });
    }
});

test('enhance runs on the quick model, whatever designs run on', async () => {

    const root = await mkdtemp(join(tmpdir(), 'enhance-model-'));

    const models: (string | undefined)[] = [];

    const provider: AgentProvider = {
        quickModel: 'quick',
        async *run({ sessionId, experimentId, model }) {

            models.push(model);
            yield { type: 'agent.message', sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), message: 'Better prompt' };
        },
        cancel: async () => {},
    };

    try {

        expect(await createSessions(createContext(root, provider).store, provider).enhance('wheel')).toBe('Better prompt');
        expect(models).toEqual(['quick']);
    } finally {

        await rm(root, { force: true, recursive: true });
    }
});

test('a full assistant refuses new sessions until one ends', async () => {

    const root = await mkdtemp(join(tmpdir(), 'session-cap-'));

    const executable = join(root, 'fake-grok');

    await writeFile(executable, '#!/bin/sh\nexec sleep 10', { mode: 0o700 });

    const provider = $$grok.create({ executable, apiKey: 'fixture' });

    const ctx = createContext(root, provider);

    const sessions = createSessions(ctx.store, provider, undefined, { maxActive: 1 });

    try {

        for (const experimentId of ['first', 'second'])
            await $$experiment.create(
                { ...ctx.store, experimentId },
                {
                    task: { requirements: 'Lift a load' },
                    environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                    objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
                },
            );

        const { sessionId } = await sessions.sendMessage('first', 'Design a lever');

        expect(sessions.isFull(provider)).toBe(true);
        await expect(sessions.sendMessage('second', 'Design a lever')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
        await sessions.cancel('first', sessionId);
        await Bun.sleep(50);
        expect(sessions.isFull(provider)).toBe(false);
    } finally {

        await rm(root, { force: true, recursive: true });
    }
});

for (const [name, script] of Object.entries({
    malformed: 'echo private',
    invalidAssembly: `echo invalid > assembly.json; echo '{"type":"end","stopReason":"end_turn"}'`,
    truncated: 'exit 0',
    failed: `echo '{"type":"end","stopReason":"end_turn"}'; exit 1`,
    symlink: `rm assembly.json; ln -s /etc/passwd assembly.json; echo '{"type":"end","stopReason":"end_turn"}'`,
    timeout: 'exec sleep 10',
})) {

    test('rejects ' + name + ' session', async () => {

        const session = await setup('echo partial > design.ts\n' + script, name === 'timeout' ? 100 : undefined);

        try {

            await session.start();
            await session.done;
            expect(session.events.at(-1)?.type).toBe('agent.failed');

            if (name === 'timeout') expect(session.events.at(-1)).toMatchObject({ reason: expect.stringContaining('timed out') });
            expect(JSON.stringify(session.events)).not.toContain('private');
            expect(await session.design()).toBe('');
        } finally {

            await session.cleanup();
        }
    });
}

test('a different provider can continue from the saved source without Grok configuration', async () => {

    const root = await mkdtemp(join(tmpdir(), 'provider-test-'));

    const experimentId = 'arm';

    const ctx = {
        ...createContext(root, {
            async *run(request) {

                const file = join(request.workspace, 'design.ts');

                const previous = await readFile(file, 'utf8');

                await writeFile(join(request.workspace, 'assembly.json'), assembly);
                await writeFile(file, (previous || design) + '\n// ' + request.message?.split('\n').at(-1));
                yield { type: 'agent.message', message: previous, eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: request.sessionId, experimentId };
            },
            async cancel() {},
        }),
        db: createFakeDb().db,
    };

    try {

        const caller = appRouter.createCaller(ctx);

        const { id: designId } = await caller.design.create({ name: 'Arm' });

        await $$designs.reserveExperiment({ db: ctx.db, designId, experimentId });

        await $$experiment.create(
            { ...ctx.store, experimentId },
            {
                task: { requirements: 'Lift a load' },
                environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
                objectives: [{ id: 'lift', metric: 'height', operator: 'atLeast', target: 1, unit: 'm' }],
            },
        );

        for (const message of ['one', 'two']) {

            const done = Promise.withResolvers<string>();

            ctx.store.emit = (event) => {

                if (event.type === 'agent.completed' || event.type === 'agent.failed') done.resolve(event.type);
            };

            await caller.agent.sendMessage({ designId, clientMessageId: crypto.randomUUID(), message });
            expect(await done.promise).toBe('agent.completed');
        }

        // The server composes later prompts from the stored conversation; the last line is the request.
        expect(await readFile(join(root, experimentId, 'workspace/design.ts'), 'utf8')).toBe(design + '\n// one\n// Current user request: two');
    } finally {

        await rm(root, { force: true, recursive: true });
    }
});

test('OAuth keeps the CLI login separate from temporary prompts and design files', async () => {

    const session = await setup(
        `
test "$GROK_MANAGED_MCPS_ENABLED" = false
echo "$*" | grep -q -- '--disallowed-tools search_tool,use_tool'
echo "$*" | grep -Fq -- '--model grok-4.7[fast=true]'
echo "$*" | grep -Fq -- '--reasoning-effort low'
test "$GROK_DISABLE_AUTOUPDATER" = 1
test "$HOME/fake-grok" = "$0"
test "$HOME" != "$PWD"
test "$(dirname "$2")" != "$HOME"
! env | grep -q '^XAI_API_KEY='
echo '{"type":"end","stopReason":"end_turn"}'`,
        undefined,
        'oauth',
    );

    try {

        await session.start();
        await session.done;
        expect(session.events.at(-1)?.type).toBe('agent.completed');
    } finally {

        await session.cleanup();
    }
});

/** Stands in for the CAD compiler: every part becomes one triangle. */
const fakeCompile: DesignSandbox['compile'] = async (source) => {

    const mesh: MeshData = {
        vertices: [
            { x: 0, y: 0, z: 0 },
            { x: 1, y: 0, z: 0 },
            { x: 0, y: 1, z: 0 },
        ],
        triangles: [[0, 1, 2]],
    };

    const parts = source.assembly.parts;

    return {
        assembly: { name: source.assembly.name, groups: [{ name: 'Parts', components: parts.map((part) => ({ id: part.id, name: part.name, material: part.material.name })) }] },
        joints: [],
        parts: parts.map((part) => ({ ...part, mesh, colliders: [{ type: 'mesh', mesh }] })),
    };
};

const PNG = '89504e470d0a1a0a';

for (const outcome of ['revised', 'invalid', 'cancelled'] as const) {

    test('visual review is scoped to the saved revision: ' + outcome, async () => {

        const root = await mkdtemp(join(tmpdir(), 'visual-'));

        const experimentId = 'preview';

        const target = { root, experimentId };

        const done = Promise.withResolvers<ExperimentEvent>();

        const reviewing = Promise.withResolvers<string>();

        const stopped = Promise.withResolvers<void>();

        const views: Buffer[] = [];

        const ctx = createContext(
            root,
            {
                async *run(input) {

                    if (input.visualReview) {

                        views.push(await readFile(join(input.workspace, 'preview.png')));
                        reviewing.resolve(input.sessionId);

                        if (outcome === 'invalid') throw new Error('Review failed');

                        if (outcome === 'cancelled') await stopped.promise;
                    }

                    await writeFile(join(input.workspace, 'design.ts'), design + (input.visualReview ? '\n// revised' : ''));
                    await writeFile(join(input.workspace, 'assembly.json'), assembly);
                    yield { type: 'agent.started', eventId: crypto.randomUUID(), sessionId: input.sessionId, timestamp: new Date().toISOString(), experimentId };
                },
                async cancel() {

                    stopped.resolve();
                },
            },
            { compile: fakeCompile },
        );

        ctx.store.emit = (event) => {

            if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve(event);
        };

        const caller = appRouter.createCaller(ctx);

        try {

            await $$experiment.create(target, { task: { requirements: 'Build an axle' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

            const { sessionId } = await ctx.sessions!.sendMessage(experimentId, 'Build an axle', { visualReview: true });

            expect(await reviewing.promise).toBe(sessionId);

            if (outcome === 'cancelled') {

                expect((await $$experiment.readSource(target)).design).toBe(design);
                await caller.agent.cancel({ experimentId, sessionId });
            }

            const last = await done.promise;

            expect(last.type).toBe(outcome === 'cancelled' ? 'agent.cancelled' : 'agent.completed');
            // The first version was saved before the review began, so the page has something to load.
            expect('preview' in last && last.preview).toBe(true);
            expect(views.map((view) => view.subarray(0, 8).toString('hex'))).toEqual([PNG]);
            expect((await $$experiment.readSource(target)).design).toBe(design + (outcome === 'revised' ? '\n// revised' : ''));
            await expect(readFile(join(root, experimentId, 'workspace/preview.png'))).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(root, experimentId, 'draft.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {

            await rm(root, { recursive: true, force: true });
        }
    });
}

/** One run of a provider with host tools against the fake compiler, ending however the script ends. */
async function toolRun(
    act: (input: AgentRequest, tools: readonly HostTool[], options: { stopped: Promise<void> } & RunOptions) => AsyncGenerator<Partial<AgentEvent> & { type: string }>,
    limits = { idleMs: 60_000, wrapUpMs: 60_000, totalMs: 120_000 },
    before?: (target: { root: string; experimentId: string }) => Promise<void>,
    options?: GenerationOptions,
    abilities: Pick<AgentProvider, 'hostTools' | 'ownProcess'> = { hostTools: true },
    requirements = 'Build an axle',
) {

    const root = await mkdtemp(join(tmpdir(), 'tool-run-'));

    const target = { root, experimentId: 'draft' };

    const events: ExperimentEvent[] = [];

    const done = Promise.withResolvers<ExperimentEvent>();

    const stops = new Map<string, () => void>();

    const provider: AgentProvider = {
        ...abilities,
        async *run(input, tools = [], options = {}) {

            const stopped = Promise.withResolvers<void>();

            stops.set(input.sessionId, stopped.resolve);

            for await (const event of act(input, tools, { ...options, stopped: stopped.promise }))
                yield {
                    eventId: crypto.randomUUID(),
                    sessionId: input.sessionId,
                    experimentId: input.experimentId,
                    timestamp: new Date().toISOString(),
                    ...event,
                } as AgentEvent;
        },
        async cancel(sessionId) {

            stops.get(sessionId)?.();
        },
    };

    const store = {
        root,
        emit: (event: ExperimentEvent) => {

            events.push(event);

            if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve(event);
        },
    };

    await $$experiment.create(target, { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
    await before?.(target);

    const sessions = createSessions(store, provider, { compile: fakeCompile }, { limits, maxTools: 2 });

    const { sessionId } = await sessions.sendMessage('draft', requirements, options);

    return { target, events, sessionId, sessions, last: done.promise, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const call = async (tools: readonly HostTool[], name: string, input: unknown) => tools.find((tool) => tool.name === name)!.run(input, new AbortController().signal);

const firstVersion = {
    summary: 'Build the axle and wheel',
    edits: [
        { file: 'design.ts', old_text: '', new_text: design },
        { file: 'assembly.json', old_text: '', new_text: assembly },
    ],
};

test('a run that goes silent keeps the version the user saw last', async () => {

    const run = await toolRun(
        async function* (_input, tools, { stopped }) {

            const built = await call(tools, 'apply_edits', firstVersion);

            expect(built.isError).toBeUndefined();
            yield { type: 'agent.progress', message: 'Thinking about the spokes', kind: 'thought' };
            await stopped;
        },
        { idleMs: 300, wrapUpMs: 60_000, totalMs: 60_000 },
    );

    try {

        const last = await run.last;

        expect(last).toMatchObject({ type: 'agent.failed', preview: true });
        expect('reason' in last && last.reason).toMatch(/timed out: the AI model stopped answering.*latest version that builds is saved/);
        expect((await $$experiment.preview(run.target)).parts.map((part) => part.id).sort()).toEqual(['axle', 'wheel']);
        expect((await $$experiment.readSource(run.target)).design).toBe(design);
        expect(run.sessions.isActive('draft')).toBe(false);
    } finally {

        await run.cleanup();
    }
});

test('a busy run outlasts the silence limit and is asked to finish before the total limit', async () => {

    const notes: (string | undefined)[] = [];

    const run = await toolRun(
        async function* (_input, tools, { inbox }) {

            await call(tools, 'apply_edits', firstVersion);

            for (let i = 0; i < 8; i++) {

                await Bun.sleep(60);
                notes.push(inbox?.());
                yield { type: 'agent.progress', message: 'Step ' + i, kind: 'thought' };
            }
        },
        { idleMs: 200, wrapUpMs: 250, totalMs: 60_000 },
    );

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed', preview: true });
        expect(notes.filter(Boolean)).toHaveLength(1);
        expect(notes.find(Boolean)).toContain('Start nothing new');
    } finally {

        await run.cleanup();
    }
});

test('a command line tool with host tools that ends its own silence may think for long too', async () => {

    const run = await toolRun(
        async function* (_input, tools) {

            await call(tools, 'apply_edits', firstVersion);
            yield { type: 'agent.progress', message: 'Thinking about the spokes', kind: 'thought' };
            await Bun.sleep(300);
            yield { type: 'agent.message', message: 'Built' };
        },
        { idleMs: 50, wrapUpMs: 60_000, totalMs: 60_000 },
        undefined,
        undefined,
        { hostTools: true, ownProcess: true },
    );

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed' });
    } finally {

        await run.cleanup();
    }
});

test('a command line tool may think for long without a word, up to the total limit', async () => {

    const limits = { idleMs: 50, wrapUpMs: 60_000, totalMs: 60_000 };

    // The tool writes the files itself and says nothing while it thinks.
    const slow = await toolRun(
        async function* ({ workspace }) {

            await Bun.sleep(300);
            await writeFile(join(workspace, 'design.ts'), design);
            await writeFile(join(workspace, 'assembly.json'), assembly);
            yield { type: 'agent.message', message: 'Built' };
        },
        limits,
        undefined,
        undefined,
        {},
    );

    const stuck = await toolRun(
        async function* (_input, _tools, { stopped }) {

            yield { type: 'agent.started' };
            await stopped;
        },
        { ...limits, totalMs: 300 },
        undefined,
        undefined,
        {},
    );

    try {

        expect(await slow.last).toMatchObject({ type: 'agent.completed' });

        const last = await stuck.last;

        expect(last.type).toBe('agent.failed');
        expect('reason' in last && last.reason).toContain('timed out after');
    } finally {

        await slow.cleanup();
        await stuck.cleanup();
    }
});

test('stopping a run keeps its latest version, but one with fewer parts than the saved design only goes to the history', async () => {

    const working = Promise.withResolvers<void>();

    const script = (source: typeof firstVersion) =>
        async function* (_input: AgentRequest, tools: readonly HostTool[], { stopped }: { stopped: Promise<void> }) {

            expect((await call(tools, 'apply_edits', source)).isError).toBeUndefined();
            working.resolve();
            await stopped;
            yield { type: 'agent.progress' as const, message: 'Stopping', kind: 'status' as const };
        };

    const first = await toolRun(script(firstVersion));

    try {

        await working.promise;
        await first.sessions.cancel('draft', first.sessionId);
        expect(await first.last).toMatchObject({ type: 'agent.cancelled', preview: true });
        expect((await $$experiment.preview(first.target)).parts).toHaveLength(2);
    } finally {

        await first.cleanup();
    }

    const source = JSON.parse(assembly);

    const second = await toolRun(
        async function* (_input, tools, { stopped }) {

            // Dropping the axle builds, so the user sees it, but the run never finished.
            const result = await call(tools, 'apply_edits', {
                summary: 'Start over',
                remove: ['axle'],
                edits: [{ file: 'design.ts', old_text: 'return { axle, wheel }', new_text: 'return { wheel }' }],
            });

            expect(result.isError).toBeUndefined();
            expect(JSON.parse(result.text).parts).toHaveLength(1);
            setTimeout(() => void second.sessions.cancel('draft', second.sessionId), 20);
            await stopped;
            yield { type: 'agent.progress', message: 'Stopping', kind: 'status' };
        },
        undefined,
        async (target) => {

            await $$experiment.saveDraft(target, { design, assembly: source }, await fakeCompile({ design, assembly: source }));
            expect(await $$experiment.keepDraft(target)).toBe('saved');
        },
    );

    try {

        const last = await second.last;

        expect(last.type).toBe('agent.cancelled');
        expect('preview' in last).toBe(false);
        expect((await $$experiment.preview(second.target)).parts).toHaveLength(2);
        expect('reason' in last && last.reason).toMatch(/fewer parts than the saved design.*design history/);

        const versions = await $$experiment.getVersions(second.target);

        expect(versions).toHaveLength(2);
        expect((await $$experiment.preview(second.target, versions[1].id)).parts.map((part) => part.id)).toEqual(['wheel']);
    } finally {

        await second.cleanup();
    }
});

test('a run without a valid course ends with what was wrong with it', async () => {

    const run = await toolRun(
        async function* () {

            yield { type: 'agent.message', message: JSON.stringify({ width: 3, sections: [{ run: 6, angle: 12 }] }) };
        },
        undefined,
        undefined,
        { autoEvaluate: true },
        {},
        'Design a rover that travels 5 metres within 10 seconds over a 12-degree incline',
    );

    try {

        const last = await run.last;

        expect(last.type).toBe('agent.failed');
        expect('reason' in last && last.reason).toMatch(/^Could not generate a valid course: .*takes 7 m.*5 m/);
    } finally {

        await run.cleanup();
    }
});

test('a run stopped after an undo keeps the version it went back to', async () => {

    const run = await toolRun(
        async function* (_input, tools, { stopped }) {

            const rename = (from: string, to: string) => call(tools, 'apply_edits', { summary: 'Rename', edits: [{ file: 'assembly.json', old_text: from, new_text: to }] });

            const name = '"name": ' + JSON.stringify(JSON.parse(assembly).name);

            await call(tools, 'apply_edits', firstVersion);
            expect((await rename(name, '"name": "Worse"')).isError).toBeUndefined();
            expect((await rename('"name": "Worse"', name)).isError).toBeUndefined();
            yield { type: 'agent.progress', message: 'Thinking', kind: 'thought' };
            await stopped;
        },
        { idleMs: 200, wrapUpMs: 60_000, totalMs: 60_000 },
    );

    try {

        expect(await run.last).toMatchObject({ type: 'agent.failed', preview: true });
        expect((await $$experiment.readSource(run.target)).assembly.name).toBe(JSON.parse(assembly).name);
    } finally {

        await run.cleanup();
    }
});

test('a team builds in the shared files, talks and leaves one design and its own record', async () => {

    const run = await toolRun(async function* (input, tools, { inbox, standby }) {

        const signal = new AbortController().signal;

        if (input.role === 'specialist') {

            // The reviewer looks and asks, but only the owner of a part changes it.
            if (input.message === 'Check it') {

                expect(tools.some((tool) => tool.name === 'apply_edits')).toBe(false);
                await call(tools, 'send_message', { to: 'Wheel', text: 'Rename the wheel to Rim.' });
                yield { type: 'agent.message', message: 'Asked Wheel for a name.' };
                expect(await standby!(signal)).toBeUndefined();

                return;
            }

            expect(tools.some((tool) => ['show_parts', 'set_environment', 'delegate', 'wait_for_team'].includes(tool.name))).toBe(false);

            let wish = inbox!() ?? (await standby!(signal));

            while (wish) {

                const { parts } = JSON.parse(assembly);

                const wheel = parts.find((part: { id: string }) => part.id === 'wheel');

                expect(wish).toContain('Rename the wheel to Rim.');
                expect((await call(tools, 'apply_edits', { summary: 'Rename the wheel', parts: [{ ...wheel, name: 'Rim' }] })).isError).toBeUndefined();
                yield { type: 'agent.message', message: 'It is called Rim now.' };
                wish = await standby!(signal);
            }

            return;
        }

        await call(tools, 'apply_edits', firstVersion);

        const started = await call(tools, 'delegate', {
            tasks: [
                { name: 'Wheel', role: 'modeler', title: 'Refine the wheel', goal: 'Wait for wishes', parts: ['wheel'] },
                { name: 'Review', role: 'reviewer', title: 'Check the design', goal: 'Check it' },
            ],
        });

        expect(started.text).toContain('Wheel, Review started');
        yield { type: 'agent.progress', message: 'Handing out the work', kind: 'thought' };

        let news = '';

        for (let more = await standby!(signal); more; more = await standby!(signal)) news += more;

        expect(news).toContain('Review is done. Report: Asked Wheel for a name.');
        expect(news).toContain('Report: It is called Rim now.');
        expect(news).toContain('Wheel: Rename the wheel (parts: wheel)');
        yield { type: 'agent.message', message: 'Both are done.' };
    });

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed', preview: true });
        expect((await $$experiment.preview(run.target)).parts.find((part) => part.id === 'wheel')?.name).toBe('Rim');

        const team = run.events.reduce<readonly TeamMember[]>(recordTeam, []);

        expect(team.map(({ name, role, status }) => [name, role, status])).toEqual([
            ['Lead', 'lead', 'done'],
            ['Wheel', 'modeler', 'done'],
            ['Review', 'reviewer', 'done'],
        ]);

        const log = run.events.reduce<readonly ActivityEntry[]>(recordActivity, []);

        expect(log.filter((entry) => entry.kind === 'note')).toMatchObject([{ actor: 'Review', to: 'Wheel', text: 'Rename the wheel to Rim.' }]);
        // What specialists say to the lead is not a reply to the user.
        expect(run.events.filter((event) => event.type === 'agent.message').map((event) => event.message)).toEqual(['Both are done.']);
        expect(run.events.every((event) => !('sessionId' in event) || event.sessionId === run.sessionId)).toBe(true);
    } finally {

        await run.cleanup();
    }
});

test('what the user adds is read in the same conversation, which then returns to the original request', async () => {

    const heard: (string | undefined)[] = [];

    const written = Promise.withResolvers<void>();

    const running = Promise.withResolvers<void>();

    const run = await toolRun(
        async function* (_input, tools, { inbox, standby }) {

            const { signal } = new AbortController();

            running.resolve();
            await written.promise;
            await call(tools, 'apply_edits', firstVersion);
            heard.push(inbox!(), inbox!());
            yield { type: 'agent.message', message: 'The wheel becomes red.' };

            // Finished with the wish, it still has to look at the original request.
            heard.push(await standby!(signal));
            yield { type: 'agent.message', message: 'DONE' };
            heard.push(await standby!(signal));
        },
        undefined,
        undefined,
        { request: 'Build an axle with a wheel' },
    );

    try {

        await running.promise;

        const wish = { id: 'wish-1', text: 'Make the wheel red' };

        expect(run.sessions.add('draft', wish)).toBe(true);
        // A retry after a lost answer.
        expect(run.sessions.add('draft', wish)).toBe(true);
        expect(run.sessions.add('other', wish)).toBe(false);
        written.resolve();

        expect(await run.last).toMatchObject({ type: 'agent.completed', preview: true });

        const [news, nothing, check, end] = heard;

        expect(news).toContain('<user_message>\nMake the wheel red\n</user_message>');
        expect(news).toContain('Build an axle with a wheel');
        expect(nothing).toBeUndefined();
        expect(check).toContain('compare the design and your replies with everything the user asked for');
        expect(check).toContain('Build an axle with a wheel');
        expect(check).toContain('Make the wheel red');
        expect(end).toBeUndefined();
        // Its confirmation is for the host, not for the user.
        expect(run.events.flatMap((event) => (event.type === 'agent.message' ? [event.message] : []))).toEqual(['The wheel becomes red.']);
        expect(run.events.filter((event) => event.type.startsWith('agent.addition'))).toMatchObject([
            { type: 'agent.addition', additionId: 'wish-1', text: 'Make the wheel red' },
            { type: 'agent.addition.read', additionIds: ['wish-1'] },
        ]);
        expect(run.sessions.add('draft', { id: 'late', text: 'Too late' })).toBe(false);
    } finally {

        await run.cleanup();
    }
});

test('a run without additions ends as before, and one that has ended its conversation takes none', async () => {

    let accepted: boolean | undefined;

    let more: string | undefined = 'not asked';

    const run = await toolRun(async function* (_input, tools, { standby }) {

        await call(tools, 'apply_edits', firstVersion);
        yield { type: 'agent.message', message: 'Built.' };
        more = await standby!(new AbortController().signal);
        accepted = run.sessions.add('draft', { id: 'late', text: 'One more thing' });
    });

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed' });
        expect(more).toBeUndefined();
        expect(accepted).toBe(false);
        expect(run.events.some((event) => event.type.startsWith('agent.addition'))).toBe(false);
        expect((await run.sessions.offers()).additions).toBe(true);
    } finally {

        await run.cleanup();
    }
});

test('the lead is told to bring in a team only when the user asked for one', async () => {

    for (const withTeam of [true, undefined]) {

        let rules = '';

        const { last, sessions, cleanup } = await toolRun(
            async function* ({ instructions }) {

                rules = instructions;
                yield { type: 'agent.message', message: 'Done.' };
            },
            undefined,
            undefined,
            { withTeam },
        );

        try {

            await last;
            expect(rules.includes(teamInstructions)).toBe(Boolean(withTeam));
            expect((await sessions.offers()).teams).toBe(true);
        } finally {

            await cleanup();
        }
    }

    // An agent without the host's tools cannot start anyone, so nothing offers it.
    expect(await createSessions({ root: tmpdir() }, { async *run() {}, async cancel() {} }, { compile: fakeCompile }).offers()).toEqual({
        models: [],
        teams: false,
        additions: false,
    });
});

test('a team that the user set up replaces the free choice of the lead, and nobody else gets in', async () => {

    const answers: string[] = [];

    let rules = '';

    const { last, cleanup } = await toolRun(
        async function* (input, tools, { standby }) {

            const { signal } = new AbortController();

            if (input.role === 'specialist') {

                answers.push(input.model + ': ' + input.instructions.includes('Use aluminum'));
                yield { type: 'agent.message', message: 'Built it.' };
                await standby!(signal);

                return;
            }

            rules = input.instructions;

            const delegate = tools.find((tool) => tool.name === 'delegate')!;

            for (const name of ['Wheels', 'Frame']) answers.push((await delegate.run({ tasks: [{ name, title: 'Build', goal: 'Build it' }] }, signal)).text);
            await standby!(signal);
            yield { type: 'agent.message', message: 'Done.' };
        },
        undefined,
        undefined,
        { withTeam: true, model: 'of-the-lead', agents: [{ name: 'Frame', role: 'modeler', note: 'Use aluminum', model: 'of-the-frame' }] },
    );

    try {

        await last;
        expect(rules).toContain('- "Frame" (modeler). The user told it: Use aluminum');
        expect(rules).not.toContain(teamInstructions);
        expect(answers).toHaveLength(3);
        expect(answers[0]).toContain('Wheels is not in it');
        expect(answers.slice(1).sort()).toEqual([expect.stringContaining('Frame started'), 'of-the-frame: true']);
    } finally {

        await cleanup();
    }
});

test('the team is asked for once in a run, also when the lead corrects alone in between', async () => {

    const asked: boolean[] = [];

    const plan = { seconds: 1, part: 'axle', axis: 'x', driver: null, checks: [{ metric: 'width', operator: 'atLeast', target: 5000 }], unsupported: [] };

    const { last, cleanup } = await toolRun(
        async function* (input, tools, { standby }) {

            const { signal } = new AbortController();

            if (input.role === 'planner') yield { type: 'agent.message', message: JSON.stringify(plan) };
            else if (input.role === 'reviewer') yield { type: 'agent.message', message: JSON.stringify({ part: 'axle', driver: null, covered: ['test-0'] }) };
            else if (input.role === 'specialist') await standby!(signal);
            else if (input.role !== 'observer') {

                asked.push(input.instructions.includes('The user put together the team'));

                if (asked.length === 1) {

                    await call(tools, 'apply_edits', firstVersion);
                    await call(tools, 'delegate', { tasks: [{ name: 'Frame', title: 'Build', goal: 'Build it' }] });
                    await standby!(signal);
                }

                yield { type: 'agent.message', message: 'Done.' };
            }
        },
        undefined,
        undefined,
        { withTeam: true, autoEvaluate: true, agents: [{ name: 'Frame', role: 'modeler' }] },
    );

    try {

        await last;
        expect(asked).toEqual([true, false, false]);
    } finally {

        await cleanup();
    }
});

test('specialists that are programs of their own only start while the server has room for them, and another run waits for its place', async () => {

    const isFull = (ownProcess: boolean) => run.sessions.isFull({ ownProcess });

    const run = await toolRun(
        async function* (input, tools, { standby }) {

            const { signal } = new AbortController();

            if (input.role === 'specialist') {

                yield { type: 'agent.message', message: 'Built it.' };
                await standby!(signal);

                return;
            }

            const task = (name: string) => ({ name, role: 'modeler', title: 'Build', goal: 'Build' });

            await call(tools, 'apply_edits', firstVersion);
            expect((await call(tools, 'delegate', { tasks: [task('Wheel'), task('Axle')] })).text).toContain('room for 1 more specialist right now');
            expect(isFull(true)).toBe(false);
            expect((await call(tools, 'delegate', { tasks: [task('Wheel')] })).text).toContain('Wheel started');
            // A provider without a program needs no place of this kind.
            expect([isFull(true), isFull(false)]).toEqual([true, false]);
            yield { type: 'agent.progress', message: 'Waiting', kind: 'thought' };
            expect(await standby!(signal)).toContain('Built it.');
        },
        undefined,
        undefined,
        undefined,
        { hostTools: true, ownProcess: true },
    );

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed' });
        expect(isFull(true)).toBe(false);
    } finally {

        await run.cleanup();
    }
});

test('near the time limit everyone is told to finish and nobody new starts', async () => {

    const heard: string[] = [];

    const run = await toolRun(
        async function* (input, tools, { inbox, standby }) {

            if (input.role === 'specialist') {

                while (!heard.length) {

                    await Bun.sleep(10);

                    const news = inbox!();

                    if (news) heard.push(news);
                }

                yield { type: 'agent.message', message: 'Stopped early.' };
                await standby!(new AbortController().signal);

                return;
            }

            const tasks = (name: string) => ({ tasks: [{ name, role: 'modeler', title: 'Build', goal: 'Build' }] });

            await call(tools, 'apply_edits', firstVersion);
            await call(tools, 'delegate', tasks('Wheel'));
            await Bun.sleep(80);
            expect(inbox!()).toContain('Start nothing new');
            expect((await call(tools, 'delegate', tasks('Late'))).text).toContain('ends soon');
            yield { type: 'agent.progress', message: 'Finishing', kind: 'thought' };
            expect(await standby!(new AbortController().signal)).toContain('Stopped early.');
        },
        { idleMs: 60_000, wrapUpMs: 50, totalMs: 60_000 },
    );

    try {

        expect(await run.last).toMatchObject({ type: 'agent.completed' });
        expect(heard[0]).toContain('The run ends soon');
    } finally {

        await run.cleanup();
    }
});

test('drafts of a stopped server are kept when the next one starts', async () => {

    const root = await mkdtemp(join(tmpdir(), 'recover-'));

    const input = { task: { requirements: 'Build an axle' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] as [] };

    const source = { design, assembly: JSON.parse(assembly) };

    try {

        for (const experimentId of ['built', 'broken', 'idle']) await $$experiment.create({ root, experimentId }, input);

        await $$experiment.saveDraft({ root, experimentId: 'built' }, source, await fakeCompile(source));
        await writeFile(join(root, 'broken/draft.json'), '{');

        expect(await $$experiment.recoverDrafts({ root })).toEqual(['built']);
        expect((await $$experiment.preview({ root, experimentId: 'built' })).parts).toHaveLength(2);
        expect(await $$experiment.recoverDrafts({ root })).toEqual([]);
        expect(await $$experiment.recoverDrafts({ root: join(root, 'missing') })).toEqual([]);

        // A server that stops again while it is keeping the draft must not lose it.
        await $$experiment.saveDraft({ root, experimentId: 'idle' }, source, await fakeCompile(source));
        await mkdir(join(root, 'idle/.keep-stopped'));
        await rename(join(root, 'idle/draft.json'), join(root, 'idle/.keep-stopped/draft.json'));
        await mkdir(join(root, 'idle/.keep-empty'));

        expect(await $$experiment.recoverDrafts({ root })).toEqual(['idle']);
        expect((await $$experiment.preview({ root, experimentId: 'idle' })).parts).toHaveLength(2);
        expect((await readdir(join(root, 'idle'))).filter((name) => name.startsWith('.') || name === 'draft.json')).toEqual([]);
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});

test('independent planning freezes dimensions, feeds a failed replay to the designer and reviews the passing revision', async () => {

    const root = await mkdtemp(join(tmpdir(), 'generated-tests-'));

    const experimentId = 'dimension';

    const target = { root, experimentId };

    const done = Promise.withResolvers<ExperimentEvent>();

    const roles: string[] = [];

    const firstMotion = Promise.withResolvers<void>();

    const sketches: string[] = [];

    const streams = new Map<number, number[]>();

    const plan: TestPlan = {
        seconds: 1,
        axis: 'x',
        part: 'axle',
        driver: null,
        checks: [
            { metric: 'width', operator: 'atLeast', target: 100 },
            { metric: 'height', operator: 'atMost', target: 30 },
        ],
        unsupported: [],
    };

    const ctx = createContext(
        root,
        {
            async *run(input) {

                roles.push(input.role ?? 'design');

                const base = { eventId: crypto.randomUUID(), sessionId: input.sessionId, experimentId, timestamp: new Date().toISOString() };

                if (input.role === 'planner') {

                    // Command line tools announce a look into a folder, although nothing is there.
                    yield { ...base, type: 'agent.message', message: 'I look for {files} first.' };
                    yield { ...base, type: 'agent.tool.started', tool: 'read_file', callId: 'look' };
                    yield { ...base, type: 'agent.tool.completed', tool: 'read_file', callId: 'look', success: false };
                    yield { ...base, type: 'agent.message', message: JSON.stringify(plan) };

                    return;
                }

                if (input.role === 'reviewer') {

                    expect(input.instructions).toContain('"target":100');

                    // An answer nobody can read is asked for again and costs the designer nothing.
                    if (roles.filter((role) => role === 'reviewer').length === 1) {

                        yield { ...base, type: 'agent.message', message: 'Everything looks covered to me.' };

                        return;
                    }

                    yield {
                        ...base,
                        type: 'agent.message',
                        message:
                            'I match the checks to the parts.' +
                            JSON.stringify({ part: input.instructions.includes('revisedAxle') ? 'revisedAxle' : 'axle', driver: null, covered: ['test-0', 'test-1'] }),
                    };

                    return;
                }

                if (input.previousIterations.length) {

                    expect((await readFile(join(input.workspace, 'preview.png'))).subarray(0, 8).toString('hex')).toBe(PNG);
                    expect(input.previousIterations.at(-1)?.evaluation.passed).toBe(input.role === 'observer');
                }

                if (input.role === 'observer') return;

                if (!input.previousIterations.length) {

                    expect(input.instructions).toContain('preview-1.json');

                    const file = join(input.workspace, 'preview-1.json');

                    for (const payload of ['{', JSON.stringify({ name: 'Axle', id: 'axle', shapes: [{ type: 'box', center: [0, 0, 0], size: [50, 10, 10] }] }), '{}']) {

                        await writeFile(file, payload);
                        yield { ...base, type: 'agent.tool.completed', tool: 'Write', callId: crypto.randomUUID(), success: true };
                    }

                    expect(sketches).toEqual(['axle']);
                }

                const attempt = input.previousIterations.length;

                if (attempt === 1) {

                    expect(input.instructions).toContain('width measured 50.000');
                    expect(input.instructions).toContain('"expected":100');
                    expect(input.instructions).toContain('"measured":50');
                    expect(input.instructions).toContain('"contactPairs":[]');
                }

                if (attempt === 2) {

                    expect(input.instructions).toContain('"regressions":["test-1"]');
                    expect(input.instructions).toContain('"publishedIteration":"' + input.previousIterations[0].id + '"');
                    expect(input.instructions).toContain('height measured 90.000');
                    expect(await readFile(join(input.workspace, 'design.ts'), 'utf8')).toBe(design);
                }

                await writeFile(join(input.workspace, 'design.ts'), design + (attempt === 1 ? '\n// wider but tall' : attempt === 2 ? '\n// wider' : ''));
                await writeFile(join(input.workspace, 'assembly.json'), assembly);

                if (!input.previousIterations.length) {

                    // Simulate while the designer is still finishing its response, without committing the draft.
                    await firstMotion.promise;
                    expect(await $$experiment.getIterations(target)).toEqual([]);
                }
            },
            async cancel() {},
        },
        {
            async compile(source) {

                const part = { ...source.assembly.parts[0], id: source.design.includes('wider') ? 'revisedAxle' : 'axle' };

                const mesh: MeshData = {
                    vertices: [
                        { x: 0, y: 0, z: 0 },
                        { x: source.design.includes('wider') ? 0.12 : 0.05, y: 0, z: 0 },
                        { x: 0, y: source.design.includes('but tall') ? 0.09 : 0.02, z: 0 },
                    ],
                    triangles: [[0, 1, 2]],
                };

                return {
                    parts: [{ ...part, mesh, colliders: [{ type: 'mesh', mesh }] }],
                    joints: [],
                    assembly: { name: 'Axle', groups: [{ name: 'Parts', components: [{ id: part.id, name: part.name, material: part.material.name }] }] },
                };
            },
        },
    );

    const emit = ctx.store.emit;

    ctx.store.emit = (event) => {

        emit?.(event);

        if (event.type === 'agent.sketch') sketches.push(event.part.id);

        if (event.type === 'agent.motion') {

            firstMotion.resolve();

            const times = streams.get(event.revision) ?? [];

            times.push(event.time);
            streams.set(event.revision, times);
            expect(event.transforms[streams.size === 1 ? 'axle' : 'revisedAxle']).toBeDefined();
        }

        if (event.type === 'agent.completed' || event.type === 'agent.failed') done.resolve(event);
    };

    try {

        await $$experiment.create(target, {
            task: { requirements: 'An axle at least 100 mm wide and at most 30 mm high' },
            environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
            objectives: [],
        });

        const { db } = createFakeDb();

        const caller = appRouter.createCaller({ ...ctx, db });

        const { id: designId } = await caller.design.create({ name: 'Axle' });

        await $$designs.reserveExperiment({ db, designId, experimentId });
        await caller.agent.sendMessage({ designId, clientMessageId: crypto.randomUUID(), message: 'An axle at least 100 mm wide and at most 30 mm high' });
        expect((await done.promise).type).toBe('agent.completed');
        expect(roles).toEqual(['planner', 'design', 'reviewer', 'reviewer', 'design', 'reviewer', 'design', 'reviewer', 'observer']);
        expect(streams.size).toBe(3);

        for (const times of streams.values()) {

            expect(times).toHaveLength(31);
            expect(times[0]).toBe(0);
            expect(times.at(-1)).toBe(1);
        }

        await expect(readFile(join(root, experimentId, 'workspace/preview-1.json'))).rejects.toMatchObject({ code: 'ENOENT' });

        const iterations = await $$experiment.getIterations(target);

        expect(iterations.map((i) => i.evaluation.passed)).toEqual([false, false, true]);

        const replay = await $$experiment.replay(target, iterations[2].id);

        expect(replay.binding).toEqual({ part: 'revisedAxle', driver: null, covered: ['test-0', 'test-1'] });
        expect(replay.config.trackPartId).toBe('revisedAxle');

        for (let attempt = 0; attempt < 100; attempt++) {

            if ((await caller.chat.history({ designId })).at(-1)?.status === 'complete') break;
            await Bun.sleep(5);
        }

        expect((await caller.chat.history({ designId })).at(-1)).toMatchObject({ status: 'complete', iterationIndex: 2 });

        const tests = (await $$experiment.get(target)).tests;

        expect(tests).toEqual(plan);

        if (tests) await expect($$experiment.freeze(target, { ...tests, checks: [] })).rejects.toMatchObject({ code: 'EEXIST' });
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});

test('invalid planner output cannot write criteria or start the designer', async () => {

    const root = await mkdtemp(join(tmpdir(), 'invalid-plan-'));

    const experimentId = 'invalid';

    const done = Promise.withResolvers<ExperimentEvent>();

    const roles: string[] = [];

    const ctx = createContext(
        root,
        {
            async *run(input) {

                roles.push(input.role ?? 'design');
                yield {
                    type: 'agent.message',
                    eventId: crypto.randomUUID(),
                    sessionId: input.sessionId,
                    experimentId,
                    timestamp: new Date().toISOString(),
                    message: '{"script":"return true"}',
                };
            },
            async cancel() {},
        },
        {
            async compile() {

                throw new Error('unexpected compile');
            },
        },
    );

    ctx.store.emit = (event) => {

        if (event.type === 'agent.completed' || event.type === 'agent.failed') done.resolve(event);
    };

    try {

        await $$experiment.create(
            { root, experimentId },
            { task: { requirements: 'Build a bracket' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] },
        );
        await ctx.sessions?.sendMessage(experimentId, 'Build a bracket', { visualReview: true, autoEvaluate: true });
        expect((await done.promise).type).toBe('agent.failed');
        expect(roles).toEqual(['planner', 'planner']);
        expect((await $$experiment.get({ root, experimentId })).tests).toBeUndefined();
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});

for (const first of ['quick', 'files'] as const) {

    test('first rover prompt freezes vehicle checks and uses only the winning sketch source: ' + first, async () => {

        const root = await mkdtemp(join(tmpdir(), 'rover-stream-'));

        const part = (id: string) => JSON.stringify({ id, name: id, shapes: [{ type: 'box', center: [0, 0, 0], size: [50, 10, 10] }] });

        const started = Promise.withResolvers<string>();

        const release = Promise.withResolvers<void>();

        const drawn = Promise.withResolvers<void>();

        const done = Promise.withResolvers<ExperimentEvent>();

        const cancelled: string[] = [];

        const ctx = createContext(
            root,
            {
                async *run(request) {

                    const base = () => ({ eventId: crypto.randomUUID(), sessionId: request.sessionId, experimentId: request.experimentId, timestamp: new Date().toISOString() });

                    if (request.role === 'sketch') {

                        started.resolve(request.sessionId);

                        if (first === 'quick') {

                            const line = part('quick');

                            yield { ...base(), type: 'agent.message', message: 'junk\n' + line.slice(0, 12) };
                            yield { ...base(), type: 'agent.message', message: line.slice(12) + '\n' };
                        }

                        await release.promise;
                        yield { ...base(), type: 'agent.message', message: part('stale') };

                        return;
                    }

                    if (request.role) throw new Error('Unexpected extra provider run');
                    await started.promise;

                    expect(request.instructions).not.toContain('preview-1.json');

                    if (first === 'quick') await drawn.promise;
                    await writeFile(join(request.workspace, 'preview-1.json'), part('files'));
                    yield { ...base(), type: 'agent.tool.completed', tool: 'Write', success: true, callId: 'write' };
                    yield { ...base(), type: 'agent.message', message: 'Designed' };
                },
                async cancel(id) {

                    cancelled.push(id);
                    release.resolve();
                },
            },
            {
                async compile() {

                    throw new Error('Expected no CAD edits');
                },
            },
        );

        const emit = ctx.store.emit;

        const sketches: string[] = [];

        ctx.store.emit = (event) => {

            emit?.(event);

            if (event.type === 'agent.sketch') {

                sketches.push(event.part.id);
                drawn.resolve();
            }

            if (event.type === 'agent.completed' || event.type === 'agent.failed') done.resolve(event);
        };

        try {

            const caller = appRouter.createCaller({ ...ctx, db: createFakeDb().db });

            const { id: designId } = await caller.design.create({ name: 'Rover' });

            const message = 'Design a rover that travels 5 metres within 10 seconds without tipping.';

            const { experimentId, sessionId } = await caller.agent.sendMessage({ designId, clientMessageId: 'rover', message });

            expect(await done.promise).toMatchObject({ type: 'agent.completed', sessionId });

            const experiment = await caller.experiment.get({ experimentId });

            expect(experiment.task.requirements).toBe(message);
            expect(experiment.task.simulation?.trackPartId).toBe('chassis');
            expect(experiment.objectives).toContainEqual({ id: 'distance', metric: 'forwardDistance', operator: 'atLeast', target: 5, unit: 'm' });
            expect(await started.promise).not.toBe(sessionId);
            expect(cancelled).toEqual([await started.promise]);
            expect(sketches).toEqual([first]);

            const events: ExperimentEvent[] = [];

            for await (const event of await caller.agent.events({ experimentId, sessionId })) {

                events.push(event);

                if (event.type === 'agent.completed') break;
            }

            expect(events.filter((e) => e.type === 'agent.sketch')).toHaveLength(1);
            expect(events.filter((e) => e.type === 'agent.message').map((e) => e.message)).toEqual(['Designed']);
            expect(events.some((e) => e.type === 'agent.progress' && e.message.startsWith('Checks for this design'))).toBe(true);
        } finally {

            release.resolve();
            await rm(root, { force: true, recursive: true });
        }
    });
}

test('the motion plays from its first frame on, however long its simulation had to wait', async () => {

    const root = await mkdtemp(join(tmpdir(), 'playback-test-'));

    const target = { root, experimentId: 'queue' };

    const ctx = createContext(root, { async *run() {}, async cancel() {} }, { compile: () => Promise.reject(new Error('Nothing to build')) });

    const done = Promise.withResolvers<void>();

    const shown: { time: number; at: number }[] = [];

    ctx.store.emit = (event) => {

        if (event.type === 'agent.motion') shown.push({ time: event.time, at: performance.now() });

        if (event.type === 'agent.completed' || event.type === 'agent.failed') done.resolve();
    };

    const engine = spyOn($$harness, 'design').mockImplementation(async (_, { live }) => {

        const show = live!({ assembly: { name: 'Lever', groups: [] }, parts: [] }, { timeStep: 0.1, steps: 4 });

        // The simulations of others go first.
        await Bun.sleep(150);

        for (const step of [0, 4]) await show({ step, transforms: {}, measurements: [] });

        return true;
    });

    try {

        await $$experiment.create(target, { task: { requirements: 'Turn' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
        await ctx.sessions?.sendMessage(target.experimentId, 'Turn', { live: true });
        await done.promise;
        expect(shown.map(({ time }) => time)).toEqual([0, 0.4]);
        // It plays at four times its speed. A timer may be a little early.
        expect(shown[1]!.at - shown[0]!.at).toBeGreaterThan(90);
    } finally {

        engine.mockRestore();
        await rm(root, { recursive: true, force: true });
    }
});

test('first four-bar draft overlaps planning and is discarded if tests are invalid', async () => {

    const root = await mkdtemp(join(tmpdir(), 'parallel-test-'));

    const target = { root, experimentId: 'wiper' };

    const started = Promise.withResolvers<string>();

    const finished = Promise.withResolvers<ExperimentEvent>();

    const ids = new Set<string>();

    let drafts = 0;

    const ctx = createContext(
        root,
        {
            async *run(request) {

                if (request.role === 'sketch') return;

                if (request.role === 'planner') {

                    ids.add(request.sessionId);
                    await started.promise;
                    yield {
                        type: 'agent.message',
                        sessionId: request.sessionId,
                        experimentId: target.experimentId,
                        eventId: crypto.randomUUID(),
                        timestamp: new Date().toISOString(),
                        message: 'invalid',
                    };

                    return;
                }

                drafts++;
                expect(request.instructions).not.toContain('preview-1.json');
                await writeFile(join(request.workspace, 'design.ts'), design);
                started.resolve(request.sessionId);
            },
            async cancel() {},
        },
        {
            async compile() {

                throw new Error('Unplanned draft was compiled');
            },
        },
    );

    ctx.store.emit = (event) => {

        if (event.type === 'agent.failed' || event.type === 'agent.completed') finished.resolve(event);
    };

    try {

        const requirements = 'Design a four-bar windshield wiper';

        await $$experiment.create(target, { task: { requirements }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });
        await ctx.sessions?.sendMessage(target.experimentId, requirements, { live: true, quickSketch: true, autoEvaluate: true });
        expect((await finished.promise).type).toBe('agent.failed');
        expect(ids.has(await started.promise)).toBe(false);
        expect(drafts).toBe(1);
        expect(await readFile(join(root, 'wiper/workspace/design.ts'), 'utf8')).toBe('');
        expect(await $$experiment.getIterations(target)).toEqual([]);
    } finally {

        await rm(root, { recursive: true, force: true });
    }
});
