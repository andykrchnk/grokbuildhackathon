import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { alive, computer, END, events, failure, say, script, SIGNED_OUT, UNKNOWN_FLAG } from './grok-fixture.ts';
import { $$agent, $$grok, type HostTool } from './index.ts';

type Settings = { run?: string; models?: string; timeoutMs?: number; idleMs?: number; leaveMs?: number; apiKey?: string; model?: string; request?: Partial<AgentRequest> };

/** A CLI that runs the given shell code, and a design folder for it. */
async function studio({ run, models, apiKey, request, ...limits }: Settings = {}) {

    const machine = await computer();

    const workspace = join(machine.root, 'design');

    await mkdir(workspace);

    const executable = await machine.install('grok', script({ run, models }));

    const provider = $$grok.create({ executable, ...limits, ...(apiKey === undefined ? { loginHome: machine.root } : { apiKey }) });

    const input: AgentRequest = {
        sessionId: 'session-1',
        experimentId: 'experiment-1',
        message: 'Make a car',
        instructions: 'Design rules.',
        task: { requirements: 'Make a car' },
        previousIterations: [],
        workspace,
        ...request,
    };

    const seen: AgentEvent[] = [];

    async function work() {

        for await (const event of $$agent.run($$agent.create(provider), input)) seen.push(event);
    }

    return Object.assign(machine, { workspace, provider, input, seen, work });
}

const text = (data: string) => ({ type: 'text', data });

test('a run reports messages and tools, and nothing private', async () => {

    await using grok = await studio({
        run:
            say('warning: sandbox: one path was left out\nA new version of grok is available', 'err') +
            say('Notice: this line is not JSON') +
            events(
                { type: 'available_commands', commands: ['x'] },
                { type: 'thought', data: 'secret-thought' },
                text('Drawing the wheel.'),
                { type: 'tool_call', toolCallId: 'tool-secret', toolName: 'write', args: { path: '/Users/somebody/design.ts' } },
                { type: 'tool_call_update', toolCallId: 'tool-secret', status: 'in_progress' },
                { type: 'tool_call_update', toolCallId: 'tool-secret', status: 'completed', output: 'secret-output' },
                { type: 'tool_call', toolCallId: 'b', toolName: 'read_file' },
                { type: 'tool_call_update', toolCallId: 'b', status: 'failed' },
                { type: 'something_new', data: 1 },
            ) +
            say('{ broken json\n[1, 2]\n{"no":"type"}') +
            events(END),
    });

    await grok.work();

    expect(grok.seen.map(({ type }) => type)).toEqual([
        'agent.started',
        'agent.message',
        'agent.tool.started',
        'agent.tool.completed',
        'agent.tool.started',
        'agent.tool.completed',
    ]);
    expect(grok.seen[1]).toMatchObject({ message: 'Drawing the wheel.' });
    expect(grok.seen[3]).toMatchObject({ tool: 'write', success: true });
    expect(grok.seen[5]).toMatchObject({ tool: 'read_file', success: false });
    expect(JSON.stringify(grok.seen)).not.toMatch(/secret|somebody/);
});

test('what the model says after a step starts a paragraph of its own', async () => {

    const step = [
        { type: 'tool_call', toolCallId: 'a', toolName: 'read_file' },
        { type: 'tool_call_update', toolCallId: 'a', status: 'completed' },
    ];

    await using grok = await studio({ run: events(...step, text('I look'), text(' first.'), ...step, text('Now'), text(' it fits.'), END) });

    await grok.work();

    expect(grok.seen.map((event) => (event.type === 'agent.message' ? event.message : '')).join('')).toBe('I look first.\n\nNow it fits.');
});

/** Shell code that keeps what the CLI was given. */
const KEEP = `printf '%s\\n' "$@" > args\nenv > env\nls -ln "$2" | cut -c1-10 > mode\ncat "$2" > prompt\n`;

const kept = async (folder: string, name: string) => (await readFile(join(folder, name), 'utf8')).trim();

test('a program gets nothing but the answer', async () => {

    await using grok = await studio({
        run: events(
            text('I look at {the plan} first.'),
            { type: 'tool_call', toolCallId: 'a', toolName: 'read_file' },
            { type: 'tool_call_update', toolCallId: 'a', status: 'completed' },
            text('{"a":'),
            text('1}'),
            END,
        ),
        request: { role: 'planner' },
    });

    await grok.work();
    expect(grok.seen.flatMap((event) => (event.type === 'agent.message' ? [event.message] : []))).toEqual(['{"a":1}']);
});

test('the last words after the step limit still arrive', async () => {

    await using grok = await studio({ run: events({ type: 'max_turns_reached' }) + 'sleep 0.6\n' + events(text('The wheel is done.'), END), leaveMs: 200 });

    expect(await failure(grok.work())).toMatchObject({ code: 'provider_failed', message: expect.stringContaining('step limit') });
    expect(grok.seen.some((event) => event.type === 'agent.message' && event.message === 'The wheel is done.')).toBe(true);
});

test('the CLI gets a private prompt, a clean environment and only file tools', async () => {

    await using grok = await studio({ run: KEEP + events(END), model: 'grok-4.7', request: { message: 'Now with a door' } });

    await grok.work();

    const args = (await kept(grok.workspace, 'args')).split('\n');

    const after = (flag: string) => args[args.indexOf(flag) + 1];

    const rules = (flag: string) => args.filter((_, index) => args[index - 1] === flag);

    expect(await kept(grok.workspace, 'mode')).toBe('-rw-------');
    expect(JSON.parse(await kept(grok.workspace, 'prompt'))).toEqual({ task: { requirements: 'Make a car' }, message: 'Now with a door' });
    // The temporary home is gone, with the prompt in it.
    expect(await stat(dirname(after('--prompt-file')!)).catch(() => 'gone')).toBe('gone');

    expect(after('--model')).toBe('grok-4.7');
    expect(after('--sandbox')).toBe('off');
    expect(after('--tools')).toBe('read_file,write,search_replace');
    expect(after('--cwd')).toBe(grok.workspace);
    expect(rules('--allow')).toEqual(['Write', 'Edit']);
    expect(rules('--deny')).toContain('Bash');
    expect(rules('--deny')).toContain('MCPTool');
    expect(rules('--deny').some((rule) => rule.startsWith('Read(/') && rule.endsWith('/**)'))).toBe(true);
    expect(rules('--deny').some((rule) => rule.startsWith('Edit(/') && rule.endsWith('/**)'))).toBe(true);

    for (const flag of ['--no-memory', '--no-plan', '--no-subagents', '--disable-web-search']) expect(args).toContain(flag);

    const env = await kept(grok.workspace, 'env');

    expect(env).toContain('HOME=' + grok.root + '\n');
    expect(env).toContain('GROK_CLAUDE_MCPS_ENABLED=false');
    expect(env).not.toContain('XAI_API_KEY');
});

test('a reviewer can only read, and a key runs without the sign-in', async () => {

    await using grok = await studio({ run: KEEP + events(END), apiKey: 'xai-key', model: 'grok-4.7', request: { role: 'observer', model: 'grok-4.6' } });

    await grok.work();

    const args = (await kept(grok.workspace, 'args')).split('\n');

    expect(args[args.indexOf('--tools') + 1]).toBe('read_file');
    expect(args[args.indexOf('--model') + 1]).toBe('grok-4.6');
    expect(args).not.toContain('--allow');
    expect(args.join(' ')).toContain('--deny Write --deny Edit');
    expect(args[args.indexOf('--rules') + 1]).toContain('preview.png');
    expect(args.join(' ')).not.toContain('xai-key');

    const env = await kept(grok.workspace, 'env');

    expect(env).toContain('XAI_API_KEY=xai-key');
    expect(env).not.toContain('HOME=' + grok.root + '\n');
});

test('a key has no tools of the host, because its runs are single prompts', async () => {

    await using grok = await studio({ run: KEEP + events(text('Done.'), END), apiKey: 'xai-key' });

    expect(grok.provider.hostTools).toBe(false);

    const check: HostTool = {
        name: 'check_design',
        description: 'Checks the design.',
        inputSchema: { type: 'object', properties: {} },
        run: () => Promise.resolve({ text: 'Fine.' }),
    };

    for await (const event of $$agent.run($$agent.create(grok.provider), grok.input, [check])) grok.seen.push(event);

    expect(grok.seen.at(-1)).toMatchObject({ type: 'agent.message', message: 'Done.' });

    const args = (await kept(grok.workspace, 'args')).split('\n');

    expect(args).toContain('--prompt-file');
    expect(args).not.toContain('agent');
    expect(args.join(' ')).toContain('--deny MCPTool');
    expect(args.join(' ')).not.toContain('check_design');
});

const stopped = (stopReason: string) => events(text('Working'), { type: 'end', stopReason });

const errored = (message: string) => events({ type: 'error', message }) + 'exit 1\n';

test.each([
    ['is too old for a flag', say(UNKNOWN_FLAG, 'err') + 'exit 2\n', 'cli_outdated', 'Update it'],
    ['is signed out', say('Error: Not signed in. Run `grok login`.', 'err') + 'exit 1\n', 'not_signed_in', 'not signed in'],
    ['has an expired sign-in', errored('Your session has expired. Please sign in again.'), 'not_signed_in', 'no longer valid'],
    ['reached the usage limit', errored("You've hit your weekly usage limit"), 'no_credit', 'usage limit'],
    ['has no credit', errored('402 Payment Required'), 'no_credit', 'no credit'],
    ['is asked too often', errored('429 Too Many Requests'), 'rate_limited', 'too many requests'],
    ['has no network', errored('error sending request: dns error'), 'unreachable', 'internet connection'],
    ['meets a server error', errored('500 Internal Server Error'), 'provider_failed', 'Grok service'],
    ['cannot start its sandbox', say('error: this sandbox could not enforce its deny list on Linux', 'err') + 'exit 1\n', 'cli_broken', 'sandbox'],
    ['may not run headless', errored('Your team administrator has disabled headless mode'), 'not_allowed', 'administrator'],
    ['uses up its turns', stopped('max_turn_requests'), 'provider_failed', 'step limit'],
    ['uses up its turns and says it first', events({ type: 'max_turns_reached' }, END), 'provider_failed', 'step limit'],
    ['uses up its turns and leaves without another word', events({ type: 'max_turns_reached' }), 'provider_failed', 'step limit'],
    ['has a full disk', say('Error: No space left on device (os error 28)', 'err') + 'exit 1\n', 'cli_broken', 'disk is full'],
    ['writes too much', stopped('max_tokens'), 'context_too_long', 'too long'],
    ['declines', stopped('refusal'), 'provider_failed', 'declined'],
    ['is cancelled by itself', stopped('cancelled'), 'provider_failed', 'stopped before'],
    ['is stopped by a hook', stopped('hook_blocked'), 'not_allowed', 'hook'],
    ['ends for an unknown reason', stopped('new_reason'), 'provider_failed', 'could not finish'],
    ['reports an unknown error', errored('Weird failure in /Users/somebody'), 'provider_failed', 'could not finish'],
    ['crashes', 'echo "panicked at /Users/somebody" >&2\nexit 101\n', 'provider_failed', 'exit code 101'],
    ['crashes in the middle', events(text('Hello')) + 'kill -SEGV $$\n', 'provider_failed', 'signal SIGSEGV'],
    ['is killed in the middle', events(text('Hello')) + 'kill -KILL $$\n', 'cli_broken', 'memory'],
    ['writes nothing', 'exit 0\n', 'provider_failed', 'without an answer'],
    ['stops without an end', events(text('Hello')), 'provider_failed', 'without an answer'],
    ['answers in another format', say('Here is your car: design.ts'), 'cli_outdated', 'could not read'],
] as const)('explains a CLI that %s', async (_name, run, code, words) => {

    await using grok = await studio({ run });

    const error = await failure(grok.work());

    expect(error.code).toBe(code);
    expect(error.message).toContain(words);
    expect(error.message).not.toMatch(/somebody|Users|dns/);
});

test('names the model that is not available, not all the others', async () => {

    await using grok = await studio({ run: errored('Cannot use this model: grok-9. Available models: auto, grok-4.7, composer-2.5'), model: 'grok-9' });

    const { code, message } = await failure(grok.work());

    expect(code).toBe('model_unavailable');
    expect(message).toContain('grok-9');
    expect(message).not.toContain('composer');
});

test('a wrong key is not a missing sign-in', async () => {

    await using grok = await studio({ run: errored('401 Unauthorized: invalid api key xai-key'), apiKey: 'xai-key' });

    const { code, message } = await failure(grok.work());

    expect(code).toBe('key_refused');
    expect(message).not.toContain('xai-key');
});

test('explains a CLI that is gone or cannot start', async () => {

    await using grok = await studio();

    await writeFile(join(grok.root, 'grok'), '\x7fELF garbage\0\0\0');
    expect((await failure(grok.work())).message).toContain('processor');

    await rm(join(grok.root, 'grok'));
    expect((await failure(grok.work())).code).toBe('cli_missing');
});

// It still works after the limit for silence, because it is never silent for that long.
test('only silence is a hang, not a long run', async () => {

    const step = 'sleep 0.25\n' + events(text('Step'));

    await using grok = await studio({ run: step + step + step + step + events(END), idleMs: 700 });

    await grok.work();
    expect(grok.seen).toHaveLength(5);
});

test.each([
    ['silent', events(text('Hello')) + 'exec sleep 60\n', { idleMs: 300 }, 'stopped answering'],
    ['endless', 'while :; do ' + 'echo \'{"type":"thought"}\'; sleep 0.05; done\n', { timeoutMs: 400 }, 'timed out after 1 minute.'],
] as const)('ends a run that is %s', async (_name, run, limits, words) => {

    await using grok = await studio({ run, ...limits });

    const { code, message } = await failure(grok.work());

    expect(code).toBe('timed_out');
    expect(message).toContain(words);
});

test('a complete answer counts even when the CLI does not leave', async () => {

    await using grok = await studio({ run: 'echo $$ > pid\n' + events(text('Done'), END) + 'exec sleep 60\n', leaveMs: 100 });

    await grok.work();

    expect(grok.seen.at(-1)).toMatchObject({ type: 'agent.message', message: 'Done' });
    expect(alive(Number(await kept(grok.workspace, 'pid')))).toBe(false);
});

test('cancel stays a cancel and leaves nothing running', async () => {

    await using grok = await studio({ run: 'sleep 60 &\necho "$! $$" > pids\n' + events(text('Hello')) + 'wait\n' });

    const agent = $$agent.create(grok.provider);

    const run = async () => {

        for await (const event of $$agent.run(agent, grok.input)) if (event.type === 'agent.message') void $$agent.cancel(agent, grok.input.sessionId);
    };

    await expect(run()).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));

    const pids = (await kept(grok.workspace, 'pids')).split(' ').map(Number);

    await Bun.sleep(50);
    expect(pids.map(alive)).toEqual([false, false]);
});

test('a CLI that ignores the request to stop is killed', async () => {

    await using grok = await studio({ run: "trap '' TERM\necho $$ > pid\n" + events(text('Hello')) + 'while :; do sleep 0.1; done\n', idleMs: 1000 });

    expect((await failure(grok.work())).code).toBe('timed_out');
    expect(alive(Number(await kept(grok.workspace, 'pid')))).toBe(false);
}, 10_000);

test('the probe is free: it never starts a run', async () => {

    const run = 'echo started > "$HOME/started"\n';

    await using ready = await studio({ run, model: 'grok-4.6-low' });

    await ready.provider.probe!();
    expect(await stat(join(ready.root, 'started')).catch(() => 'none')).toBe('none');

    await using signedOut = await studio({ run, models: say(SIGNED_OUT) });

    expect((await failure(signedOut.provider.probe!())).code).toBe('not_signed_in');

    await using unknown = await studio({ run, model: 'grok-9' });

    expect(await failure(unknown.provider.probe!())).toMatchObject({ code: 'model_unavailable', message: expect.stringContaining('grok-9') });
});

test('needs full paths', () => {

    expect(() => $$grok.create({ executable: 'grok', apiKey: 'key' })).toThrow('path');
    expect(() => $$grok.create({ executable: '/x/grok', loginHome: 'home' })).toThrow('GROK_LOGIN_HOME');
});

// Only root can change the owner of files, so this only shows that a missing setpriv is explained.
test.if(process.platform === 'darwin')('another user needs setpriv', async () => {

    await using grok = await studio();

    const runAs = { uid: process.getuid!(), gid: process.getgid!() };

    const provider = $$grok.create({ executable: join(grok.root, 'grok'), loginHome: grok.root, runAs });

    const work = async () => {

        for await (const _ of provider.run(grok.input));
    };

    expect(await failure(work())).toMatchObject({ code: 'cli_broken', message: expect.stringContaining('setpriv') });
});
