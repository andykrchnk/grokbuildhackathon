import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { $$agent, $$claude, AgentError, type HostTool, type RunOptions } from './index.ts';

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

const text = (value: string) => [start, ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: value }), ...end('end_turn')];

const use = (name: string, input: object) => [
    start,
    ...block(0, { type: 'tool_use', id: 'call-' + name, name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(input) }),
    ...end('tool_use'),
];

const encode = (events: object[]) => events.map((event) => 'event: ' + (event as { type: string }).type + '\ndata: ' + JSON.stringify(event) + '\n\n').join('');

const headers = { 'content-type': 'text/event-stream' };

const sse = (events: object[]) => new Response(encode(events), { headers });

const say = (value: string) => sse(text(value));

/** A stream that sends its first events and then breaks or falls silent. */
const broken = (events: object[], ending: 'drop' | 'silent') =>
    new Response(
        new ReadableStream({
            start(controller) {

                controller.enqueue(new TextEncoder().encode(encode(events)));

                if (ending === 'drop') setTimeout(() => controller.error(new TypeError('terminated')), 5);
            },
        }),
        { headers },
    );

const request: Omit<AgentRequest, 'workspace'> = {
    sessionId: 'session-1',
    experimentId: 'experiment-1',
    message: 'Make a car',
    instructions: 'Design rules',
    task: { requirements: 'Make a car' },
    previousIterations: [],
};

async function converse(
    replies: (() => Response)[],
    { tools, options, role, ...claude }: { tools?: HostTool[]; options?: RunOptions; role?: AgentRequest['role']; stallMs?: number; maxTurns?: number } = {},
) {

    const workspace = await mkdtemp(join(tmpdir(), 'claude-recovery-'));

    const bodies: Record<string, any>[] = [];

    const fetch = (async (_url: string, init: RequestInit) => {

        bodies.push(JSON.parse(String(init.body)));

        const reply = replies[bodies.length - 1];

        if (!reply) throw new Error('Unexpected request');

        return reply();
    }) as unknown as typeof globalThis.fetch;

    const agent = $$agent.create($$claude.create({ apiKey: 'fixture', fetch, retryMs: 1, ...claude }));

    const events: AgentEvent[] = [];

    try {

        for await (const event of $$agent.run(agent, { ...request, workspace, role }, tools, options)) events.push(event);

        return { bodies, events, error: undefined };
    } catch (error) {

        return { bodies, events, error };
    } finally {

        await rm(workspace, { recursive: true, force: true });
    }
}

const lines = (events: AgentEvent[]) => events.map((event) => ('message' in event ? event.type + ': ' + event.message : event.type));

const RETRY = 'agent.progress: Lost the connection to Claude. Trying again…';

for (const [name, failure] of [
    ['a dropped connection', () => broken([start], 'drop')],
    ['an overload inside the stream', () => sse([start, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }])],
    ['a silent stream', () => broken([start], 'silent')],
] as const) {

    test(name + ' is asked again with the same conversation', async () => {

        const { bodies, events, error } = await converse([failure, () => say('Done.')], { stallMs: 60 });

        expect(error).toBeUndefined();
        expect(lines(events)).toEqual(['agent.started', RETRY, 'agent.message: Done.']);
        expect(bodies[1]!.messages).toEqual(bodies[0]!.messages);
    });
}

for (const message of [
    'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
    'Your credit balance is too low to access the Anthropic API.',
]) {

    test('a spent budget fails at once and says so: ' + message.slice(0, 30), async () => {

        const spent = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 });

        const { bodies, error } = await converse([spent], {});

        expect(bodies).toHaveLength(1);
        expect(error).toMatchObject({ message: expect.stringContaining('API budget is used up') });
    });
}

test('a refused key fails at once with a reason the user can act on', async () => {

    const denied = () => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 });

    const { bodies, error } = await converse([denied]);

    expect(bodies).toHaveLength(1);
    expect(error).toBeInstanceOf(AgentError);
    expect((error as Error).message).toContain('API key');
});

const failure = (status: number, type: string, message: string, details?: object) => () =>
    Response.json(
        { type: 'error', error: { type, message: message + ' raw provider text', details } },
        // The SDK repeats some requests by itself; here only the provider's own tries count.
        { status, headers: { 'x-should-retry': 'false' } },
    );

for (const [name, code, reply] of [
    ['a refused key', 'key_refused', failure(401, 'authentication_error', 'invalid x-api-key')],
    ['a key without permission', 'key_refused', failure(403, 'permission_error', 'Your API key does not have permission')],
    ['no credit', 'no_credit', failure(400, 'invalid_request_error', 'Your credit balance is too low.')],
    ['a billing problem', 'no_credit', failure(402, 'billing_error', 'Check your billing')],
    ['a spending limit', 'no_credit', failure(429, 'rate_limit_error', 'Reached', { error_code: 'enforced_spend_limit_reached' })],
    ['an unknown model', 'model_unavailable', failure(404, 'not_found_error', 'model: claude-opus-5-6')],
    ['a prompt that is too long', 'context_too_long', failure(400, 'invalid_request_error', 'prompt is too long: 1100000 tokens > 1000000 maximum')],
    ['a request that is too large', 'context_too_long', failure(413, 'invalid_request_error', 'Request exceeds the maximum size')],
    ['another bad request', 'provider_failed', failure(400, 'invalid_request_error', 'messages: text must not be empty')],
] as const) {

    test(name + ' fails at once with a code and words for whoever owns the key', async () => {

        const { bodies, error } = await converse([reply]);

        expect(bodies).toHaveLength(1);
        expect(error).toBeInstanceOf(AgentError);
        expect(error).toMatchObject({ code });
        expect((error as Error).message).not.toMatch(/server’s|raw provider text/);
    });
}

for (const [name, code, reply] of [
    ['a usage limit', 'rate_limited', failure(429, 'rate_limit_error', 'Slow down')],
    ['an overload', 'provider_failed', failure(529, 'overloaded_error', 'Overloaded')],
    ['a server error', 'provider_failed', failure(500, 'api_error', 'Internal')],
    ['a silent answer', 'timed_out', () => broken([start], 'silent')],
    ['a connection that keeps breaking', 'unreachable', () => broken([start], 'drop')],
] as const) {

    test(name + ' that does not pass ends with a code', async () => {

        const { events, error } = await converse(Array(5).fill(reply), { stallMs: name === 'a silent answer' ? 20 : 20_000 });

        expect(events.filter((event) => event.type === 'agent.progress')).toHaveLength(4);
        expect(error).toBeInstanceOf(AgentError);
        expect(error).toMatchObject({ code });
    });
}

test('a conversation that fills the context says so', async () => {

    const { error } = await converse([() => sse([...text('Half').slice(0, -2), ...end('model_context_window_exceeded')])]);

    expect(error).toMatchObject({ code: 'context_too_long' });
});

test('the probe is one short question to the chosen model', async () => {

    const bodies: Record<string, any>[] = [];

    const create = (reply: () => Response) =>
        $$claude.create({
            apiKey: 'fixture',
            model: 'claude-sonnet-5-6',
            fetch: (async (_url: string, init: RequestInit) => {

                bodies.push(JSON.parse(String(init.body)));

                return reply();
            }) as unknown as typeof globalThis.fetch,
        });

    await create(() => Response.json({ ...start.message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' })).probe!();

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: 'claude-sonnet-5-6', max_tokens: 1000, output_config: { effort: 'low' } });
    expect(bodies[0]!.tools).toBeUndefined();

    await expect(create(failure(401, 'authentication_error', 'invalid x-api-key')).probe!()).rejects.toMatchObject({ code: 'key_refused' });

    const offline = create(() => {

        throw new TypeError('fetch failed');
    });

    await expect(offline.probe!()).rejects.toMatchObject({ code: 'unreachable' });
    // It is tried twice. A plain time limit does not survive the first try in Bun 1.3.14.
    await expect(offline.probe!(AbortSignal.any([AbortSignal.timeout(20)]))).rejects.toMatchObject({ code: 'timed_out' });
});

test('an answer cut off by the output limit is discarded and continued in smaller steps', async () => {

    const cut = () => sse([...use('build', { part: 'wheel' }).slice(0, -2), ...end('max_tokens')]);

    const calls: unknown[] = [];

    const build: HostTool = {
        name: 'build',
        description: 'Builds',
        inputSchema: { type: 'object', properties: {} },
        run: async (input) => {

            calls.push(input);

            return { text: 'ok' };
        },
    };

    const { bodies, events, error } = await converse([cut, () => say('Done.')], { tools: [build] });

    expect(error).toBeUndefined();
    expect(calls).toEqual([]);
    expect(lines(events)).toContain('agent.message: Done.');
    expect(bodies[1]!.messages).toHaveLength(1);
    expect(bodies[1]!.messages[0].content.at(-1).text).toContain('smaller steps');
});

test('tool calls say what they do and what came out, and notes arrive with the results', async () => {

    const measure: HostTool = {
        name: 'measure',
        description: 'Measures',
        inputSchema: { type: 'object', properties: {} },
        label: (input) => 'Measuring ' + (input as { part: string }).part,
        run: async () => ({ text: '{"mm":12}', detail: '12 mm' }),
    };

    const notes = ['Wheel modeler: the bore is 8 mm'];

    const { bodies, events } = await converse([() => sse(use('measure', { part: 'axle' })), () => say('Done.')], {
        tools: [measure],
        role: 'specialist',
        options: { inbox: () => notes.shift() },
    });

    expect(events.filter((event) => event.type.startsWith('agent.tool'))).toMatchObject([{ label: 'Measuring axle' }, { success: true, detail: '12 mm' }]);

    // A specialist reads files and changes them only through the host's tools.
    expect(bodies[0]!.tools.map((tool: { name: string }) => tool.name)).toEqual(['Read', 'measure']);
    expect(bodies[1]!.messages.at(-1).content).toMatchObject([{ type: 'tool_result' }, { type: 'text', text: 'Wheel modeler: the bore is 8 mm' }]);
});

test('an agent that is done can be given more and keeps the whole conversation', async () => {

    const more = ['Review to you: widen the bore', undefined];

    const { bodies, events, error } = await converse([() => say('The wheel is built.'), () => say('The bore is wider.')], {
        options: { standby: async () => more.shift() },
    });

    expect(error).toBeUndefined();
    // The second answer is a paragraph of its own.
    expect(lines(events)).toEqual(['agent.started', 'agent.message: The wheel is built.', 'agent.message: \n\nThe bore is wider.']);
    expect(bodies[1]!.messages.slice(-2)).toMatchObject([
        { role: 'assistant', content: [{ type: 'text', text: 'The wheel is built.' }] },
        { role: 'user', content: [{ type: 'text', text: 'Review to you: widen the bore' }] },
    ]);
});

test('running out of steps ends the run instead of failing it', async () => {

    const { events, error } = await converse([() => sse(use('Read', { path: 'design.ts' })), () => sse(use('Read', { path: 'design.ts' }))], { maxTurns: 2 });

    expect(error).toBeUndefined();
    expect(lines(events).at(-1)).toBe('agent.progress: Reached the step limit of one run');
});

test('ask answers one question with structured output and no tools', async () => {

    let body: Record<string, any> = {};

    const fetch = (async (_url: string, init: RequestInit) => {

        body = JSON.parse(String(init.body));

        return Response.json({
            id: 'msg',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-6',
            content: [{ type: 'text', text: '{"ok":true}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    }) as unknown as typeof globalThis.fetch;

    const agent = $$agent.create($$claude.create({ apiKey: 'fixture', fetch }));

    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

    expect(await $$agent.ask(agent, { system: 'Answer', message: 'Is it?', model: 'claude-sonnet-5-6', schema })).toBe('{"ok":true}');
    expect(body).toMatchObject({ model: 'claude-sonnet-5-6', output_config: { effort: 'low', format: { type: 'json_schema', schema } } });
    expect(body.tools).toBeUndefined();
});

test('a key goes to Anthropic, whatever address the environment of the server names', async () => {

    const before = process.env.ANTHROPIC_BASE_URL;

    process.env.ANTHROPIC_BASE_URL = 'https://gateway.test';

    const hosts: string[] = [];

    const fetch = (async (url: string) => {

        hosts.push(new URL(url).host);

        return Response.json({ ...start.message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    }) as unknown as typeof globalThis.fetch;

    try {

        await $$claude.create({ apiKey: 'fixture', fetch }).probe!();
        await $$claude.create({ apiKey: 'fixture', fetch, baseUrl: 'https://chosen.test' }).probe!();
    } finally {

        if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
        else process.env.ANTHROPIC_BASE_URL = before;
    }

    expect(hosts).toEqual(['api.anthropic.com', 'chosen.test']);
});
