import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$grok } from '@repo/agent';
import { $$experiment } from '@repo/harness';
import type { ExperimentEvent, MeshData, TestPlan } from '@repo/types';

import { createAgentProvider } from './agent-provider.ts';
import { $$designs } from './designs.ts';
import { appRouter, createContext } from './index.ts';
import { clearanceEdit } from './sessions.ts';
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

for (const outcome of ['revised', 'unavailable', 'invalid', 'cancelled'] as const) {

    test('visual review is scoped to the saved revision: ' + outcome, async () => {

        const root = await mkdtemp(join(tmpdir(), 'visual-'));

        const experimentId = 'preview';

        const target = { root, experimentId };

        const done = Promise.withResolvers<ExperimentEvent>();

        const request = Promise.withResolvers<{ requestId: string; sessionId: string; revision: number }>();

        const views: Buffer[] = [];

        const ctx = createContext(
            root,
            {
                async *run(input) {

                    if (input.visualReview) {

                        views.push(await readFile(join(input.workspace, 'preview.png')));

                        if (outcome === 'invalid') throw new Error('Review failed');
                    }

                    await writeFile(join(input.workspace, 'design.ts'), design + (input.visualReview ? '\n// revised' : ''));
                    await writeFile(join(input.workspace, 'assembly.json'), assembly);
                    yield { type: 'agent.started', eventId: crypto.randomUUID(), sessionId: input.sessionId, timestamp: new Date().toISOString(), experimentId };
                },
                async cancel() {},
            },
            {
                async compile(source) {

                    const part = source.assembly.parts[0];

                    const mesh: MeshData = {
                        vertices: [
                            { x: 0, y: 0, z: 0 },
                            { x: 1, y: 0, z: 0 },
                            { x: 0, y: 1, z: 0 },
                        ],
                        triangles: [[0, 1, 2]],
                    };

                    return {
                        assembly: { name: source.assembly.name, groups: [{ name: 'Parts', components: [{ id: part.id, name: part.name, material: part.material.name }] }] },
                        joints: [],
                        parts: [{ ...part, mesh, colliders: [{ type: 'mesh', mesh }] }],
                    };
                },
            },
        );

        ctx.store.emit = (event) => {

            if (event.type === 'agent.preview' && event.requestId) request.resolve({ requestId: event.requestId, sessionId: event.sessionId, revision: event.revision });

            if (['agent.completed', 'agent.failed', 'agent.cancelled'].includes(event.type)) done.resolve(event);
        };

        const caller = appRouter.createCaller(ctx);

        try {

            await $$experiment.create(target, { task: { requirements: 'Build an axle' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] });

            const { sessionId } = await ctx.sessions!.sendMessage(experimentId, 'Build an axle', { visualReview: true });

            const capture = await request.promise;

            expect(capture.sessionId).toBe(sessionId);
            expect((await $$experiment.readSource(target)).design).toBe(design);

            const submit = caller.viewport.submitScreenshot;

            const input = { experimentId, ...capture, png: null };

            await expect(submit({ ...input, revision: capture.revision + 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
            await expect(submit({ ...input, sessionId: 'wrong' })).rejects.toMatchObject({ code: 'CONFLICT' });
            await expect(submit({ ...input, png: 'bm90YW5pbWFnZQ==' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });

            // A 1024 × 512 monochrome PNG.
            const bytes = Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAABAAAAAIAAQAAAAA0tiMUAAAAVklEQVR4nO3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAO8GAg8AAQRJ74kAAAAASUVORK5CYII=',
                'base64',
            );

            if (outcome === 'cancelled') await caller.agent.cancel({ experimentId, sessionId });
            else await submit({ ...input, png: outcome === 'unavailable' ? null : bytes.toString('base64') });
            expect((await done.promise).type).toBe(outcome === 'cancelled' ? 'agent.cancelled' : 'agent.completed');
            await expect(submit(input)).rejects.toMatchObject({ code: 'CONFLICT' });
            expect(views).toEqual(outcome === 'revised' || outcome === 'invalid' ? [bytes] : []);
            expect((await $$experiment.readSource(target)).design).toBe(design + (outcome === 'revised' ? '\n// revised' : ''));
            await expect(readFile(join(root, experimentId, 'workspace/preview.png'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {

            await rm(root, { recursive: true, force: true });
        }
    });
}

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

    const png = Buffer.from('fixture');

    const ctx = createContext(
        root,
        {
            async *run(input) {

                roles.push(input.role ?? 'design');

                const base = { eventId: crypto.randomUUID(), sessionId: input.sessionId, experimentId, timestamp: new Date().toISOString() };

                if (input.role === 'planner') {

                    yield { ...base, type: 'agent.message', message: JSON.stringify(plan) };

                    return;
                }

                if (input.role === 'reviewer') {

                    expect(input.message).toContain('"target":100');

                    if (roles.length === 3) {

                        yield { ...base, type: 'agent.message', message: 'invalid response' };

                        return;
                    }

                    yield {
                        ...base,
                        type: 'agent.message',
                        message:
                            'Binding follows\n~~~json\n' +
                            JSON.stringify({ part: input.message?.includes('revisedAxle') ? 'revisedAxle' : 'axle', driver: null, covered: ['test-0', 'test-1'] }) +
                            '\n~~~',
                    };

                    return;
                }

                if (input.previousIterations.length) {

                    expect(await readFile(join(input.workspace, 'preview.png'))).toEqual(png);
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

        if (event.type === 'agent.preview' && event.requestId) {

            expect(ctx.sessions?.preview(experimentId, event.sessionId, event.revision)?.samples).toHaveLength(8);
            ctx.sessions?.submitScreenshot({ ...event, requestId: event.requestId }, png);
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
            expect(events.some((e) => e.type === 'agent.progress' && e.message.startsWith('Frozen checks'))).toBe(true);
        } finally {

            release.resolve();
            await rm(root, { force: true, recursive: true });
        }
    });
}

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

test('clearance repair retries malformed output and requires one unique literal replacement', async () => {

    let requests = 0;

    const source = 'const gap = 2;';

    const revised = await clearanceEdit(source, async () => (++requests === 1 ? 'invalid' : 'Proposed edit: {"before":"gap = 2","after":"gap = 4"}'));

    expect(revised).toBe('const gap = 4;');
    expect(requests).toBe(2);
    expect(await clearanceEdit('a a', async () => '{"before":"a","after":"b"}')).toBeNull();
    expect(await clearanceEdit(source, async () => '[{"before":"2","after":"4"}]')).toBeNull();
});
