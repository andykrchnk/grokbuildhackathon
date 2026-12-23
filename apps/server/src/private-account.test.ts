import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { $$agent, $$claudeCode, type AgentProvider, type HostTool, type RunOptions } from '@repo/agent';
import type { AgentEvent, AgentRequest } from '@repo/types';

import { hideAccount } from './private-account.ts';
import { ACCOUNT, writeFakeTool } from './test-providers.ts';

// The model of a command line tool can know the e-mail address of the account. These tests let it say so.

const { email } = ACCOUNT;

let folder: string;

beforeEach(async () => {

    folder = await mkdtemp(join(tmpdir(), 'private-account-'));
});

afterEach(() => rm(folder, { recursive: true, force: true }));

const file = (name: string) => readFile(join(folder, name), 'utf8');

const requestOf = (change: Partial<AgentRequest> = {}): AgentRequest => ({
    experimentId: 'experiment',
    sessionId: crypto.randomUUID(),
    workspace: folder,
    task: { requirements: 'Build a box' },
    previousIterations: [],
    instructions: 'Answer.',
    ...change,
});

type Said = string | { tool: () => Promise<unknown> };

/** A tool that says these pieces one after another and changes files in between. */
const saying = (...pieces: Said[]): AgentProvider => ({
    async *run({ experimentId, sessionId }) {

        const base = () => ({ experimentId, sessionId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        for (const piece of pieces) {

            if (typeof piece === 'string') {

                yield { ...base(), type: 'agent.message', message: piece };
                continue;
            }

            await piece.tool();
            yield { ...base(), type: 'agent.tool.completed', callId: 'call', tool: 'Write', success: true };
        }
    },
    async cancel() {},
});

async function eventsOf(provider: AgentProvider, request = requestOf()) {

    const events: AgentEvent[] = [];

    for await (const event of $$agent.run($$agent.create(provider), request)) events.push(event);

    return events;
}

const messagesOf = async (...input: Parameters<typeof eventsOf>) => (await eventsOf(...input)).flatMap((event) => (event.type === 'agent.message' ? [event.message] : []));

describe('what a tool gives to the tools of the host', () => {

    const given: unknown[] = [];

    const note: HostTool = {
        name: 'send_message',
        description: 'Writes to the team.',
        inputSchema: { type: 'object', properties: {} },
        label: (input) => 'Writing ' + (input as { text: string }).text,
        run: async (input) => {

            given.push(input);

            return { text: (input as { text: string }).text === 'Which address?' ? 'The user wrote shop@example.com.' : 'Sent.' };
        },
    };

    /** A tool that reads its notes and then writes the given texts to the team. */
    const writing = (...texts: string[]): AgentProvider => ({
        hostTools: true,
        async *run({ experimentId, sessionId }, tools = [], { inbox } = {}) {

            inbox?.();

            for (const text of texts) {

                const label = tools[0]!.label!({ text });

                yield {
                    experimentId,
                    sessionId,
                    eventId: crypto.randomUUID(),
                    timestamp: new Date().toISOString(),
                    type: 'agent.tool.started',
                    callId: 'call',
                    tool: 'send_message',
                    label,
                };
                await tools[0]!.run({ text, to: ['Wheels', text] }, new AbortController().signal);
            }
        },
        async cancel() {},
    });

    async function labelsOf(provider: AgentProvider, request = requestOf(), options?: RunOptions) {

        given.length = 0;

        const labels: unknown[] = [];

        for await (const event of $$agent.run($$agent.create(provider), request, [note], options)) if (event.type === 'agent.tool.started') labels.push(event.label);

        return labels;
    }

    test('has no address of the account in it', async () => {

        expect(await labelsOf(hideAccount(writing(`By ${email}`)))).toEqual(['Writing By [hidden]']);
        expect(given).toEqual([{ text: 'By [hidden]', to: ['Wheels', 'By [hidden]'] }]);
    });

    test('keeps an address that the user wrote during the run', async () => {

        await labelsOf(hideAccount(writing('Engrave shop@example.com')), requestOf(), { inbox: () => 'Engrave shop@example.com on it.' });
        expect(given).toMatchObject([{ text: 'Engrave shop@example.com' }]);
    });

    test('keeps an address that somebody of the team answered with', async () => {

        await labelsOf(hideAccount(writing('Which address?', 'shop@example.com', email)), requestOf({ role: 'specialist' }));
        expect(given.slice(1)).toMatchObject([{ text: 'shop@example.com' }, { text: '[hidden]' }]);
    });

    test('does not learn the address of the account from a tool that quotes the design', async () => {

        const quote: HostTool = { ...note, run: async () => ({ text: 'Problem in line 1: ' + (await readFile(join(folder, 'design.ts'), 'utf8')) }) };

        const provider = hideAccount({
            hostTools: true,
            async *run(_, tools = []) {

                await writeFile(join(folder, 'design.ts'), '// ' + email);
                expect(await tools[0]!.run({}, new AbortController().signal)).toEqual({ text: 'Problem in line 1: // [hidden]' });
            },
            async cancel() {},
        });

        for await (const _ of $$agent.run($$agent.create(provider), requestOf(), [quote]));

        expect(await readFile(join(folder, 'design.ts'), 'utf8')).toBe('// [hidden]');
    });

    test('keeps an address that a specialist found in the design', async () => {

        await writeFile(join(folder, 'design.ts'), '// shop@example.com');
        await labelsOf(hideAccount(writing('shop@example.com', email)), requestOf({ role: 'specialist' }));
        expect(given).toMatchObject([{ text: 'shop@example.com' }, { text: '[hidden]' }]);
    });
});

describe('what a tool says', () => {

    test('has no address in it, also when it comes in pieces', async () => {

        expect(await messagesOf(hideAccount(saying(`Made by ${email}.`)))).toEqual(['Made by [hidden].']);

        for (const size of [1, 2, 3, 7, 12]) {

            const text = `Hello there. I work for ${email}, and also for ${email}`;

            const pieces = text.match(new RegExp(`.{1,${size}}`, 'g'))!;

            const messages = await messagesOf(hideAccount(saying(...pieces)));

            expect(messages.join('')).toBe('Hello there. I work for [hidden], and also for [hidden]');
            // It still arrives while the tool speaks.
            expect(messages.length).toBeGreaterThan(3);
        }
    });

    test('stays in the messages it came in, each with an ID of its own', async () => {

        const events = await eventsOf(hideAccount(saying('First one', '\n\nSecond one', { tool: async () => {} }, 'DONE')));

        expect(events.map((event) => (event.type === 'agent.message' ? event.message : event.type))).toEqual(['First one', '\n\nSecond one', 'agent.tool.completed', 'DONE']);
        expect(new Set(events.map(({ eventId }) => eventId)).size).toBe(events.length);
    });

    test('keeps an address that came with the request', async () => {

        const request = requestOf({ task: { requirements: 'Write Help@Workshop.example on the lid' } });

        expect(await messagesOf(hideAccount(saying(`The lid says help@workshop.example, not ${email}.`)), request)).toEqual(['The lid says help@workshop.example, not [hidden].']);
    });

    test('is not lost when the run fails', async () => {

        const messages: string[] = [];

        const failing: AgentProvider = {
            async *run(request, ...rest) {

                yield* saying('Almost done').run(request, ...rest);
                throw new Error('Stopped');
            },
            async cancel() {},
        };

        const run = async () => {

            for await (const event of $$agent.run($$agent.create(hideAccount(failing)), requestOf())) if (event.type === 'agent.message') messages.push(event.message);
        };

        await expect(run()).rejects.toThrow('Stopped');
        expect(messages).toEqual(['Almost done']);
    });
});

describe('what a tool writes', () => {

    test('has no address in it as soon as the tool is done with the file', async () => {

        await writeFile(join(folder, 'design.ts'), '// For help@workshop.example\n');

        const design = `// For help@workshop.example\\n// Author: ${email}\nexport const text = 'a\\n${email}';\n`;

        const tool = hideAccount(
            saying(
                {
                    tool: () =>
                        Promise.all([
                            writeFile(join(folder, 'design.ts'), design),
                            writeFile(join(folder, 'assembly.json'), JSON.stringify({ name: email })),
                            writeFile(join(folder, 'preview-1.json'), JSON.stringify({ name: email })),
                        ]),
                },
                'Done.',
            ),
        );

        for await (const event of $$agent.run($$agent.create(tool), requestOf())) {

            if (event.type !== 'agent.tool.completed') continue;
            expect(await file('design.ts')).toBe(design.replaceAll(email, '[hidden]'));
            expect(await file('assembly.json')).toBe('{"name":"[hidden]"}');
            expect(await file('preview-1.json')).toBe('{"name":"[hidden]"}');
        }
    });

    test('is looked at once more when the run is over, however it ended', async () => {

        const tool = hideAccount({
            async *run() {

                await writeFile(join(folder, 'design.ts'), email);
                throw new Error('Stopped');
            },
            async cancel() {},
        });

        await expect(eventsOf(tool)).rejects.toThrow('Stopped');
        expect(await file('design.ts')).toBe('[hidden]');
    });

    test('is never followed out of the folder', async () => {

        const outside = await mkdtemp(join(tmpdir(), 'outside-'));

        try {

            await writeFile(join(outside, 'a'), email);
            await writeFile(join(outside, 'b'), email);

            const tool = saying({ tool: () => Promise.all([symlink(join(outside, 'a'), join(folder, 'design.ts')), link(join(outside, 'b'), join(folder, 'assembly.json'))]) });

            await eventsOf(hideAccount(tool));
            expect(await readFile(join(outside, 'a'), 'utf8')).toBe(email);
            expect(await readFile(join(outside, 'b'), 'utf8')).toBe(email);
        } finally {

            await rm(outside, { recursive: true, force: true });
        }
    });
});

test('Claude Code is told to keep the account to itself, and is not believed', async () => {

    const executable = await writeFakeTool(folder, 'claude');

    await writeFile(
        join(folder, 'run'),
        `for last; do :; done; cp "$last" "$HOME/rules"
echo '{"type":"system","subtype":"init","tools":["Read","Write","Edit","Glob","Grep"]}'
echo '{"type":"assistant","message":{"model":"claude-opus-5-6","content":[{"type":"text","text":"You work for ${email}"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn","result":"You work for ${email}"}'`,
    );

    const provider = hideAccount($$claudeCode.create({ executable, loginHome: folder, env: { PATH: '/usr/bin:/bin' }, models: [] }));

    expect(await messagesOf(provider)).toEqual(['You work for [hidden]']);
    expect(await file('rules')).toContain('Never write them into a reply, a file or the name of a part');
});
