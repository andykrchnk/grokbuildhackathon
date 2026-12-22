import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentEvent } from '@repo/types';

import { $$agent, $$claude } from './index.ts';

const start = {
    type: 'message_start',
    message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], usage: { input_tokens: 1, output_tokens: 1 } },
};

const block = (index: number, content_block: object, ...deltas: object[]) => [
    { type: 'content_block_start', index, content_block },
    ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
    { type: 'content_block_stop', index },
];

const end = (stop_reason: string) => [{ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }];

const thinking = (...titles: string[]) =>
    block(0, { type: 'thinking', thinking: '', signature: '' }, ...titles.map((title) => ({ type: 'thinking_delta', thinking: title })), {
        type: 'signature_delta',
        signature: 'signed',
    });

const sse = (events: { type: string }[]) =>
    new Response(events.map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });

test('a run reports what Claude thinks about and which files it writes before any text exists', async () => {

    const workspace = await mkdtemp(join(tmpdir(), 'claude-status-'));

    const replies = [
        [
            start,
            ...thinking('Sizing the wheels.\n', '', 'Planning the ramp.\n'),
            ...block(
                1,
                { type: 'tool_use', id: 'call', name: 'Write', input: {} },
                { type: 'input_json_delta', partial_json: JSON.stringify({ path: 'design.ts', content: 'export {}' }) },
            ),
            ...end('tool_use'),
        ],
        [start, ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'The car is ready.' }), ...end('end_turn')],
    ];

    const bodies: Record<string, any>[] = [];

    let beta = '';

    const fetch = (async (_url: string, init: RequestInit) => {

        bodies.push(JSON.parse(String(init.body)));
        beta = new Headers(init.headers).get('anthropic-beta') ?? '';

        return sse(replies[bodies.length - 1]!);
    }) as unknown as typeof globalThis.fetch;

    const agent = $$agent.create($$claude.create({ apiKey: 'fixture', fetch }));

    const events: AgentEvent[] = [];

    try {

        for await (const event of $$agent.run(agent, {
            sessionId: 'session-1',
            experimentId: 'experiment-1',
            workspace,
            message: 'Make a car',
            instructions: 'Design rules',
            commands: ['engine history --json'],
            task: { requirements: 'Make a car' },
            previousIterations: [],
        }))
            events.push(event);

        expect(await readFile(join(workspace, 'design.ts'), 'utf8')).toBe('export {}');
    } finally {

        await rm(workspace, { recursive: true, force: true });
    }

    expect(events.map((event) => ('message' in event ? event.type + ': ' + event.message : event.type))).toEqual([
        'agent.started',
        'agent.progress: Sizing the wheels.',
        'agent.progress: Planning the ramp.',
        'agent.progress: Writing the design files…',
        'agent.tool.started',
        'agent.tool.completed',
        'agent.message: The car is ready.',
    ]);

    expect(bodies[0]!.thinking).toEqual({ type: 'adaptive', display: 'titles' });
    expect(beta).toContain('thinking-display-titles-2026-12-01');

    // Thinking goes back exactly as it arrived.
    expect(bodies[1]!.messages[1].content[0]).toEqual({ type: 'thinking', thinking: 'Sizing the wheels.\nPlanning the ramp.\n', signature: 'signed' });
});
