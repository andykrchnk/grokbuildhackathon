import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { alive, claudeSignIn, computer, events, failure, say } from './cli-fixture.ts';
import { $$agent, $$claudeCode, type CliRunOptions } from './index.ts';

// The scripts repeat lines that Claude Code 2.1.337 really wrote. Only paths and IDs are others.

const VERSION = '2.1.337 (Claude Code)';

const SIGNED_IN = '{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "email": "somebody@example.com",\n  "orgName": "Secret Org",\n  "subscriptionType": "max"\n}';

const SIGNED_OUT = '{\n  "loggedIn": false,\n  "authMethod": "none",\n  "apiProvider": "firstParty"\n}';

const INIT = {
    type: 'system',
    subtype: 'init',
    cwd: '/x',
    tools: ['Edit', 'Glob', 'Grep', 'Read', 'Write'],
    mcp_servers: [],
    model: 'claude-opus-5-5',
    permissionMode: 'acceptEdits',
};

const END = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', result: 'Done.', terminal_reason: 'completed', num_turns: 2, permission_denials: [] };

const answer = (...content: object[]) => ({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content }, parent_tool_use_id: null });

const text = (words: string) => answer({ type: 'text', text: words });

const call = (id: string, name: string, input: object) => answer({ type: 'tool_use', id, name, input });

const outcome = (id: string, content: string, is_error?: boolean) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error === undefined ? {} : { is_error }) }] },
});

const piece = (content_block: object) => ({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block } });

/** A request that failed: the tool puts the reason into an answer and into a result that calls itself a success. */
const failed = (reason: string, error?: string, more: object = {}) =>
    events(
        INIT,
        {
            type: 'assistant',
            message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: reason }] },
            ...(error ? { error, is_api_error_message: true } : {}),
        },
        { type: 'result', subtype: 'success', is_error: true, result: reason, stop_reason: 'stop_sequence', terminal_reason: 'api_error', permission_denials: [], ...more },
    ) + 'exit 1\n';

type Script = { version?: string; status?: string; run?: string };

function script({ version = say(VERSION), status = say(SIGNED_IN), run = events(INIT, END) }: Script = {}) {

    return `#!/bin/sh\ncase "$1" in\n--version)\n${version};;\nauth)\n[ "$*" = "auth status" ] || exit 9\n${status};;\n*)\n${run};;\nesac\n`;
}

type Settings = Script & Omit<Partial<CliRunOptions>, 'executable' | 'loginHome'> & { request?: Partial<AgentRequest> };

/** A Claude Code that runs the given shell code, and a design folder for it. */
async function studio({ run, version, status, request, ...options }: Settings = {}) {

    const machine = await computer();

    const workspace = join(machine.root, 'design');

    await mkdir(workspace);

    const executable = await machine.install('.local/bin/claude', script({ run, version, status }));

    // There it works only for the account of a person.
    if (options.hosted) await machine.install('.claude/.credentials.json', JSON.stringify(claudeSignIn('max')));

    const setup = { executable, loginHome: machine.root };

    const provider = $$claudeCode.create({ ...setup, ...options });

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

    return Object.assign(machine, { workspace, setup, provider, input, seen, work });
}

const kept = async (folder: string, name: string) => (await readFile(join(folder, name), 'utf8')).trim();

/** Shell code that keeps what the tool was given. */
const KEEP = `printf '%s\\n' "$@" > args\nenv > env\ncat > prompt\nfor arg; do [ "$flag" = --append-system-prompt-file ] && cp -p "$arg" rules; flag=$arg; done\n`;

test('a run reports messages, tools and progress, and nothing private', async () => {

    await using claude = await studio({
        run:
            say('Warning: something about /Users/somebody', 'err') +
            say('This line is not JSON') +
            events(
                INIT,
                { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } },
                answer({ type: 'thinking', thinking: 'secret-thought' }),
                text('Reading first.'),
                call('toolu_1', 'Read', { file_path: '/Users/somebody/design/design.ts' }),
                outcome('toolu_1', 'secret-content'),
                call('toolu_2', 'Grep', { pattern: 'secret-pattern' }),
                outcome('toolu_2', 'secret-match'),
                piece({ type: 'text', text: '' }),
                piece({ type: 'tool_use', id: 'toolu_3', name: 'Write', input: {} }),
                call('toolu_3', 'Write', { file_path: 'design.ts', content: 'one\ntwo\nthree' }),
                outcome('toolu_3', 'The file has been updated.'),
                call('toolu_4', 'Edit', { file_path: 'assembly.json', old_string: 'a', new_string: 'b\nc' }),
                outcome('toolu_4', 'secret-error', true),
                { type: 'user', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: 'secret-note' }] } },
                text('The car has a door.'),
                text('It opens.'),
                { type: 'something_new', data: 1 },
                END,
            ),
    });

    await claude.work();

    const shown = claude.seen.map((event) =>
        event.type === 'agent.tool.started'
            ? [event.tool, event.label]
            : event.type === 'agent.tool.completed'
              ? [event.tool, event.success, event.detail]
              : [event.type, 'message' in event ? event.message : undefined],
    );

    expect(shown).toEqual([
        ['agent.started', undefined],
        ['agent.message', 'Reading first.'],
        ['Read', 'Read design.ts'],
        ['Read', true, undefined],
        ['Grep', 'Searched the files'],
        ['Grep', true, undefined],
        ['agent.progress', 'Writing the design files…'],
        ['Write', 'Wrote design.ts'],
        ['Write', true, '3 lines'],
        ['Edit', 'Edited assembly.json'],
        ['Edit', false, undefined],
        ['agent.message', 'The car has a door.'],
        ['agent.message', '\n\nIt opens.'],
    ]);
    expect(JSON.stringify(claude.seen)).not.toMatch(/secret|somebody|toolu/);
});

test('the tool gets the prompt in private, a clean environment and only file tools', async () => {

    await using claude = await studio({
        run: KEEP + events(INIT, END),
        effort: 'low',
        env: {
            PATH: '/usr/bin:/bin',
            LANG: 'en_US.UTF-8',
            HTTPS_PROXY: 'http://proxy.test:1',
            CLAUDE_CONFIG_DIR: '/x/claude',
            CLAUDECODE: '1',
            CLAUDE_CODE_ENTRYPOINT: 'cli',
            CLAUDE_CODE_OAUTH_TOKEN: 'secret-token',
            ANTHROPIC_API_KEY: 'secret-key',
            ANTHROPIC_AUTH_TOKEN: 'secret-token',
            ANTHROPIC_BASE_URL: 'http://secret.test',
            MONGODB_URI: 'secret-database',
            SESSION_SECRET: 'secret-session',
            NODE_OPTIONS: '--require secret',
        },
        request: { message: 'Now with a door' },
    });

    await claude.work();

    const args = (await kept(claude.workspace, 'args')).split('\n');

    const after = (flag: string) => args[args.indexOf(flag) + 1];

    expect(JSON.parse(await kept(claude.workspace, 'prompt'))).toEqual({ task: { requirements: 'Make a car' }, message: 'Now with a door' });
    expect(args.join(' ')).not.toMatch(/door|Design rules/);

    expect(args[0]).toBe('-p');
    expect(after('--output-format')).toBe('stream-json');
    expect(after('--tools')).toBe('Read,Write,Edit,Glob,Grep');
    expect(after('--permission-mode')).toBe('acceptEdits');
    expect(after('--permission-prompts')).toBe('none');
    expect(after('--model')).toBe('opus');
    expect(after('--effort')).toBe('low');
    expect(Number(after('--max-turns'))).toBeGreaterThan(5);

    const rules = await kept(claude.workspace, 'rules');

    expect(rules).toStartWith('Design rules.');
    expect(rules).toContain(join(claude.workspace, 'design.ts'));
    // Only this account can read the file, and it is gone after the run.
    expect((await stat(join(claude.workspace, 'rules'))).mode & 0o777).toBe(0o600);
    expect(await stat(after('--append-system-prompt-file')!).catch(() => 'gone')).toBe('gone');

    for (const flag of ['--verbose', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) expect(args).toContain(flag);

    for (const flag of ['--bare', '--dangerously-skip-permissions', '--mcp-config', '--add-dir']) expect(args).not.toContain(flag);

    const env = await kept(claude.workspace, 'env');

    const names = env.split('\n').map((line) => line.split('=')[0]!);

    expect(env).toContain('HOME=' + claude.root + '\n');
    expect(names).toEqual(expect.arrayContaining(['LANG', 'HTTPS_PROXY', 'CLAUDE_CONFIG_DIR', 'USER']));
    expect(env).not.toContain('secret');
    expect(names.filter((name) => /^(CLAUDECODE|CLAUDE_CODE_(?!DISABLE_)|ANTHROPIC_|NODE_OPTIONS)/.test(name))).toEqual([]);
});

test.each(['observer', 'planner', 'reviewer'] as const)('a run as %s can only read', async (role) => {

    await using claude = await studio({ run: KEEP + events(INIT, END), request: { role, model: 'sonnet' } });

    await claude.work();

    const args = (await kept(claude.workspace, 'args')).split('\n');

    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep');
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
    expect(args[args.indexOf('--effort') + 1]).toBe('low');
    expect((await kept(claude.workspace, 'rules')).includes('preview.png')).toBe(role === 'observer');
});

test.each([undefined, 'specialist'] as const)('whoever builds thinks longer than whoever answers a question (%s)', async (role) => {

    await using claude = await studio({ run: KEEP + events(INIT, END), request: { role } });

    await claude.work();

    const args = (await kept(claude.workspace, 'args')).split('\n');

    expect(args[args.indexOf('--effort') + 1]).toBe('medium');
});

test('a program gets nothing but the answer, and people get everything', async () => {

    const list = [
        INIT,
        { type: 'assistant', message: { id: 'm-1', content: [{ type: 'text', text: 'I look at {the plan} first.' }] } },
        { type: 'assistant', message: { id: 'm-1', content: [{ type: 'tool_use', id: 'c-1', name: 'Read', input: { file_path: '/x/preview.png' } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c-1' }] } },
        { type: 'assistant', message: { id: 'm-2', content: [{ type: 'text', text: '{"a":1}' }] } },
        { ...END, result: '{"a":1}' },
    ];

    const messages = (seen: readonly AgentEvent[]) => seen.flatMap((event) => (event.type === 'agent.message' ? [event.message] : []));

    await using reviewer = await studio({ run: events(...list), request: { role: 'reviewer' } });

    await reviewer.work();
    expect(messages(reviewer.seen)).toEqual(['{"a":1}']);

    await using designer = await studio({ run: events(...list) });

    await designer.work();
    expect(messages(designer.seen)).toEqual(['I look at {the plan} first.', '{"a":1}']);
});

test('a retry is progress, and the run can still succeed', async () => {

    const retry = (attempt: number, error: string, error_status: number | null) => ({
        type: 'system',
        subtype: 'api_retry',
        attempt,
        max_retries: 10,
        retry_delay_ms: 514,
        error_status,
        error,
    });

    await using claude = await studio({ run: events(INIT, retry(1, 'overloaded', 529), retry(2, 'unknown', null), text('Done.'), END) });

    await claude.work();

    expect(claude.seen.flatMap((event) => (event.type === 'agent.progress' ? [[event.kind, event.message]] : []))).toEqual([
        ['status', 'Claude is overloaded. Trying again (1 of 10)…'],
        ['status', 'Lost the connection to Claude. Trying again (2 of 10)…'],
    ]);
});

test.each([
    // What the installed version wrote in a run without a sign-in or against a stand-in for the service.
    ['is signed out', failed('Not logged in · Please run /login', 'authentication_failed'), 'not_signed_in', 'not signed in'],
    ['has a wrong key', failed('Invalid API key · Fix external API key', 'authentication_failed'), 'not_signed_in', 'no longer valid'],
    [
        'meets an overload',
        failed('API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.', 'server_error'),
        'provider_failed',
        'Claude service',
    ],
    ['meets a server error', failed('API Error: 500 Internal server error. This is a server-side issue, usually temporary.', 'server_error'), 'provider_failed', 'Claude service'],
    ['is asked too often', failed('API Error: Request rejected (429) · This request would exceed your rate limit', 'rate_limit'), 'rate_limited', 'too many requests'],
    ['has no credit', failed('Credit balance is too low', 'billing_error'), 'no_credit', 'no credit'],
    [
        'gets too much to read',
        failed('Prompt is too long · the request is ~250000 tokens', 'invalid_request', { terminal_reason: 'prompt_too_long' }),
        'context_too_long',
        'too long',
    ],
    ['writes too much', failed("API Error: Claude's response exceeded the 128000 output token maximum.", 'max_output_tokens'), 'context_too_long', 'too long to finish'],
    ['declines', failed("API Error: Opus 5.5's safeguards flagged this message.", 'invalid_request', { stop_reason: 'refusal' }), 'provider_failed', 'declined'],
    ['has no network', failed('API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)', 'server_error'), 'unreachable', 'internet connection'],
    [
        'uses up its turns',
        events(INIT, { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Reached maximum number of turns (2)'], terminal_reason: 'max_turns' }) + 'exit 1\n',
        'provider_failed',
        'step limit',
    ],
    ['is too old for a flag', say("error: unknown option '--restricted'", 'err') + 'exit 1\n', 'cli_outdated', 'Update it'],
    // From the documentation of its errors.
    ['has an expired sign-in', failed('Login expired · Please run /login', 'authentication_failed'), 'not_signed_in', 'no longer valid'],
    ['has a sign-in that is too old', failed('Login reached its time limit · Please run /login'), 'not_signed_in', 'no longer valid'],
    ['has a revoked sign-in', failed('OAuth token revoked · Please run /login'), 'not_signed_in', 'no longer valid'],
    ['gets a 401', failed('Please run /login · API Error: 401 OAuth token has expired.'), 'not_signed_in', 'no longer valid'],
    ['shares its sign-in', failed('Could not refresh your login because another Claude Code process is refreshing it. Try again.'), 'provider_failed', 'Another Claude Code'],
    ['reached its session limit', failed("You've hit your session limit · resets 3:45pm", 'rate_limit'), 'no_credit', 'Next reset: 3:45pm.'],
    ['reached its weekly limit', failed("You've hit your weekly limit · resets Mon 12:00am", 'rate_limit'), 'no_credit', 'Next reset: Mon 12:00am.'],
    ['reached the limit of a model', failed("You've hit your Opus limit"), 'no_credit', 'usage limit'],
    ['reached its spend limit', failed("You've hit your monthly spend limit · raise it at claude.ai/settings/usage"), 'no_credit', 'spend limit'],
    ['is slowed down', failed('API Error: Server is temporarily limiting requests (not your usage limit)', 'rate_limit'), 'provider_failed', 'Claude service'],
    ['has a blocked account', failed('Your account is on hold. Visit claude.ai', 'account_on_hold'), 'not_allowed', 'does not allow'],
    ['has a disabled organization', failed('This organization has been disabled.'), 'not_allowed', 'does not allow'],
    ['has a paused organization', failed('Usage is paused for your organization'), 'not_allowed', 'does not allow'],
    ['may not use its subscription', failed("Claude Code can't use your Claude subscription"), 'not_allowed', 'does not allow'],
    ['has to use a key', failed('Your organization requires an API key. Create one, or ask your admin.'), 'not_allowed', 'does not allow'],
    ['has a full disk in the words of the system', say('No space left on device (os error 28)', 'err') + 'exit 1\n', 'cli_broken', 'disk is full'],
    ['is too old for a model', failed('Claude Code 2.1.260 does not support this model; version 2.1.300 or newer is required'), 'cli_outdated', 'Update it'],
    ['cannot connect', failed('Unable to connect to API. Check your internet connection'), 'unreachable', 'internet connection'],
    ['waits too long', failed('Request timed out'), 'timed_out', 'stopped answering'],
    ['loses the answer', failed('API Error: The response stopped arriving'), 'timed_out', 'stopped answering'],
    ['has a full disk', failed('ENOSPC: no space left on device'), 'cli_broken', 'disk is full'],
    // A text that nobody knows yet still has a kind.
    ['names only the kind', failed('Weird failure in /Users/somebody', 'billing_error'), 'no_credit', 'no credit'],
    ['reports an unknown error', failed('Weird failure in /Users/somebody', 'unknown'), 'provider_failed', 'could not finish'],
    [
        'fails in the middle',
        events(INIT, { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom in /Users/somebody'] }) + 'exit 1\n',
        'provider_failed',
        'could not finish',
    ],
    ['crashes', 'echo "TypeError at /Users/somebody" >&2\nexit 7\n', 'provider_failed', 'exit code 7'],
    ['is stopped from outside', events(INIT, text('Hello')) + 'exit 143\n', 'provider_failed', 'stopped before'],
    ['ends without a result', events(INIT, text('Hello')), 'provider_failed', 'without an answer'],
    ['answers in another format', say('Here is your car.'), 'cli_outdated', 'could not read'],
] as const)('explains a Claude Code that %s', async (_name, run, code, words) => {

    await using claude = await studio({ run });

    const error = await failure(claude.work());

    expect(error.code).toBe(code);
    expect(error.message).toContain(words);
    expect(error.message).not.toMatch(/somebody|Users|%|API Error/);
    // The error text of the tool never looks like words of the agent.
    expect(claude.seen.filter(({ type }) => type === 'agent.message').map((event) => 'message' in event && event.message)).toEqual(run.includes('Hello') ? ['Hello'] : []);

    // The text finds the same problem again, with commands to type.
    const problem = $$claudeCode.problem(error.code!, { ...claude.setup, message: error.message });

    expect(problem).toMatchObject({ code, detail: error.message });

    if (code === 'not_signed_in') expect(problem.steps[0]).toEndWith('claude auth login');

    if (code === 'cli_outdated') expect(problem.steps[0]).toEndWith('claude update');
});

test.each([
    ["There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it. Run --model to pick a different model.", 'model_not_found'],
    ['Claude Opus is not available with the Claude Pro plan', undefined],
    ["Model 'opus' not found", undefined],
    ['Model "opus" is restricted by your organization\'s settings', undefined],
    ['Something new', 'model_not_found'],
])('names the chosen model when it is not available: %s', async (reason, kind) => {

    await using claude = await studio({ run: failed(reason, kind) });

    expect(await failure(claude.work())).toEqual({ code: 'model_unavailable', message: 'Your Claude account cannot use the model opus. Choose another one.' });
});

const NO_WRITE = '<tool_use_error>Error: No such tool available: Write. Write is disabled for this session, in subagents as well as here.</tool_use_error>';

test.each([
    [
        'nobody could approve it',
        [
            INIT,
            call('a', 'Write', { file_path: 'design.ts', content: 'x' }),
            { type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: 'a', decision_reason: 'no approval surface in this session' },
            outcome('a', 'Permission for this tool use was denied.', true),
            text('I could not write.'),
            END,
        ],
    ],
    [
        'a rule took the tool away',
        [{ ...INIT, tools: ['Glob', 'Grep', 'Read'] }, call('a', 'Write', { file_path: 'design.ts', content: 'x' }), outcome('a', NO_WRITE, true), text('I could not write.'), END],
    ],
    [
        'only the result says so',
        [
            INIT,
            call('a', 'Edit', { file_path: 'design.ts', old_string: 'a', new_string: 'b' }),
            outcome('a', '<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>', true),
            { ...END, permission_denials: [{ tool_name: 'Edit', tool_use_id: 'a', tool_input: { file_path: 'design.ts' } }] },
        ],
    ],
])('notices that no design file could be written: %s', async (_name, list) => {

    await using claude = await studio({ run: events(...list) });

    expect(await failure(claude.work())).toMatchObject({ code: 'not_allowed', message: expect.stringContaining('not allowed to write the design files') });
});

test('a refusal outside of the design does not spoil a run', async () => {

    const denied = (tool_name: string, file_path: string) => ({ tool_name, tool_use_id: 'x', tool_input: { file_path } });

    await using claude = await studio({
        run: events(
            INIT,
            call('a', 'Read', { file_path: '/etc/hosts' }),
            { type: 'system', subtype: 'permission_denied', tool_name: 'Read', tool_use_id: 'a' },
            outcome('a', '/etc/hosts is outside /x; --restricted confines the file tools to the working directory.', true),
            { ...END, permission_denials: [denied('Read', '/etc/hosts'), denied('Write', '/tmp/outside.txt')] },
        ),
    });

    await claude.work();
    expect(claude.seen.at(-1)).toMatchObject({ type: 'agent.tool.completed', success: false, detail: 'Not allowed' });

    // The second try worked.
    await using again = await studio({
        run: events(INIT, call('b', 'Write', { file_path: 'design.ts', content: 'x' }), outcome('b', 'File created successfully.'), {
            ...END,
            permission_denials: [denied('Write', 'design.ts')],
        }),
    });

    await again.work();
});

test('cancel stays a cancel and leaves nothing running', async () => {

    await using claude = await studio({ run: 'sleep 60 &\necho "$! $$" > pids\n' + events(INIT, text('Hello')) + 'wait\n' });

    const agent = $$agent.create(claude.provider);

    const run = async () => {

        for await (const event of $$agent.run(agent, claude.input)) if (event.type === 'agent.message') void $$agent.cancel(agent, claude.input.sessionId);
    };

    await expect(run()).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));

    const pids = (await kept(claude.workspace, 'pids')).split(' ').map(Number);

    await Bun.sleep(50);
    expect(pids.map(alive)).toEqual([false, false]);
});

test('finds the tool where its installers put it', async () => {

    await using machine = await computer();

    const find = (path = '') => $$claudeCode.find({ env: {}, home: machine.root, path, systemFolders: [] });

    expect(await find()).toMatchObject({
        loginHome: machine.root,
        problem: { code: 'cli_missing', steps: ['curl -fsSL https://claude.ai/install.sh | bash'], docsUrl: expect.stringContaining('code.claude.com') },
    });

    const old = await machine.install('.claude/local/claude', script());

    expect(await find()).toEqual({ loginHome: machine.root, executable: old });

    const current = await machine.install('.local/bin/claude', script());

    expect(await find()).toEqual({ loginHome: machine.root, executable: current });

    await machine.install('bin/claude', script({ version: say('claude 1.0, a drawing program') }));
    // Another program with this name does not hide the right one.
    expect(await find(join(machine.root, 'bin'))).toMatchObject({ executable: current });

    await rm(current);
    await rm(old);
    expect(await find(join(machine.root, 'bin'))).toMatchObject({ problem: { code: 'cli_missing', title: 'This is another program' } });
});

test('checks the version and the sign-in, and passes on nothing about the account', async () => {

    await using ready = await studio();

    const result = await $$claudeCode.check(ready.setup);

    expect(result).toMatchObject({ version: '2.1.337', signedIn: true });
    expect(result.models.map(({ id }) => id)).toEqual(['opus', 'fable', 'sonnet']);
    expect(result.models[0]).toMatchObject({ recommended: true });
    expect(result.models.filter(({ highUsage }) => highUsage).map(({ id }) => id)).toEqual(['fable']);
    expect(JSON.stringify(result)).not.toMatch(/somebody|Secret|max/);
    expect(await $$claudeCode.status(ready.setup)).toEqual({ signedIn: true });

    await using signedOut = await studio({ status: say(SIGNED_OUT) + 'exit 1\n' });

    expect(await $$claudeCode.check(signedOut.setup)).toEqual({ version: '2.1.337', signedIn: false, models: [] });
    expect(await $$claudeCode.status(signedOut.setup)).toEqual({ signedIn: false });
});

test('an old version is never asked, because it could answer the question for money', async () => {

    await using old = await studio({ version: say('2.1.40 (Claude Code)'), status: 'touch "$HOME/asked"\n' });

    for (const ask of [$$claudeCode.check, $$claudeCode.status, () => old.provider.probe!()]) expect((await failure(ask(old.setup))).code).toBe('cli_outdated');

    expect(await stat(join(old.root, 'asked')).catch(() => 'never')).toBe('never');
    expect(await $$claudeCode.find({ env: {}, home: old.root, path: '', systemFolders: [] })).toMatchObject({
        problem: { code: 'cli_outdated', steps: ['HOME=' + old.root + ' ' + old.setup.executable + ' update'] },
    });
});

test('the probe is free: it never starts a run', async () => {

    const run = 'touch "$HOME/started"\n';

    await using ready = await studio({ run });

    await ready.provider.probe!();

    await using signedOut = await studio({ run, status: say(SIGNED_OUT) + 'exit 1\n' });

    expect((await failure(signedOut.provider.probe!())).code).toBe('not_signed_in');

    for (const { root } of [ready, signedOut]) expect(await stat(join(root, 'started')).catch(() => 'never')).toBe('never');
});

// A server that strangers use starts it the same way but without the tools that start a program to search,
// because it has no terminal and no settings of the user anyway.
test.each([
    [undefined, false],
    ['planner' as const, false],
    [undefined, true],
    ['planner' as const, true],
])('the arguments are exactly these (role: %p, on a server: %p)', async (role, hosted) => {

    await using claude = await studio({
        run: KEEP + events(INIT, END),
        hosted,
        effort: 'high',
        env: { CLAUDE_CONFIG_DIR: '/x/claude', NODE_EXTRA_CA_CERTS: '/x/cert.pem', HTTPS_PROXY: 'http://secret.test', LANG: 'C' },
        request: { role },
    });

    await claude.work();

    const args = (await kept(claude.workspace, 'args')).split('\n');

    expect(args.pop()).toEndWith('/rules.txt');
    expect(args).toEqual([
        ...['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--restricted', '--strict-mcp-config'],
        ...['--tools', (role ? 'Read' : 'Read,Write,Edit') + (hosted ? '' : ',Glob,Grep'), '--permission-mode', 'acceptEdits', '--permission-prompts', 'none'],
        ...['--no-session-persistence', '--disable-slash-commands', '--max-turns', '30', '--model', 'opus', '--effort', 'high', '--append-system-prompt-file'],
    ]);

    // `_`, PWD and SHLVL come from the shell that stands for Claude Code.
    const names = (await kept(claude.workspace, 'env')).split('\n').map((line) => line.split('=')[0]!);

    const always = ['CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'DISABLE_AUTOUPDATER', 'HOME', 'PATH'];

    // The environment is the one of the server there, and not the one of the user.
    const own = ['CLAUDE_CONFIG_DIR', 'HTTPS_PROXY', 'LANG', 'LOGNAME', 'NODE_EXTRA_CA_CERTS', 'USER'];

    expect(names.filter((name) => !/^(_|PWD|OLDPWD|SHLVL)$/.test(name)).sort()).toEqual([...always, ...(hosted ? [] : own)].sort());
});

test('offers its models and no direct questions', async () => {

    await using claude = await studio();

    expect(claude.provider.models?.map(({ id }) => id)).toEqual(['opus', 'fable', 'sonnet']);
    expect(claude.provider.ask).toBeUndefined();
});

test('on a server for everybody it works only while the account belongs to a person', async () => {

    await using claude = await studio({ run: 'touch "$HOME/started"\n' + events(INIT, END), hosted: true });

    const file = '.claude/.credentials.json';

    // Joined an organization after the sign-in.
    await claude.install(file, JSON.stringify(claudeSignIn('team')));
    expect(await failure(claude.work())).toMatchObject({ code: 'sign_in_failed', message: expect.stringContaining('personal Claude plan') });

    // Says nothing that TendonAI could read.
    await claude.install(file, '{');
    expect((await failure(claude.work())).code).toBe('not_signed_in');
    expect(await Bun.file(join(claude.root, 'started')).exists()).toBe(false);

    await claude.install(file, JSON.stringify(claudeSignIn('pro')));
    await claude.work();
    expect(await Bun.file(join(claude.root, 'started')).exists()).toBe(true);
});
