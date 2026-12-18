import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$grok } from '@repo/agent';
import { $$experiment } from '@repo/harness';
import type { ExperimentEvent } from '@repo/types';

import { createAgentProvider } from './agent-provider.ts';
import { appRouter, createContext } from './index.ts';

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

    const ctx = createContext(root, provider);

    const caller = appRouter.createCaller(ctx);

    const experimentId = 'lift';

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
        start: () => caller.agent.sendMessage({ experimentId, message: 'Design a lever' }),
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

    const ctx = createContext(root, {
        async *run(request) {

            const file = join(request.workspace, 'design.ts');

            const previous = await readFile(file, 'utf8');

            await writeFile(join(request.workspace, 'assembly.json'), assembly);
            await writeFile(file, (previous || design) + '\n// ' + request.message);
            yield { type: 'agent.message', message: previous, eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: request.sessionId, experimentId };
        },
        async cancel() {},
    });

    try {

        const caller = appRouter.createCaller(ctx);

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

            await caller.agent.sendMessage({ experimentId, message });
            expect(await done.promise).toBe('agent.completed');
        }

        expect(await readFile(join(root, experimentId, 'workspace/design.ts'), 'utf8')).toBe(design + '\n// one\n// two');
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
