import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, spyOn, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { alive, computer, events, failure, say } from './cli-fixture.ts';
import { $$agent, $$antigravity, type CliRunOptions } from './index.ts';

// The scripts repeat lines that Antigravity 1.5.1 really wrote against a stand-in for the service. Only paths and IDs are others.

const INIT = {
    event: 'init',
    conversation_id: 'conversation-secret',
    init: { cwd: '/x', agent: 'tendon-designer', tools: ['read_file', 'run_command', 'write_file'], permission_mode: 'request-review' },
};

const step = (step_index: number, state: string, step_type: string, more: object = {}) => ({
    event: 'step_update',
    step_update: { conversation_id: 'conversation-secret', step_index, state, step_type, ...more },
});

const text = (index: number, text_delta: string, state = 'DONE') => step(index, state, 'agent_response', { text_delta });

const tool = (index: number, state: string, name: string, Path: string, more: object = {}) =>
    step(index, state, 'tool', { tool_name: name, tool_info: { name, parameters: { Path }, ...more } });

/** A call that works, from its start to its end. */
const call = (index: number, name: string, path: string) => [tool(index, 'ACTIVE', name, path), tool(index, 'DONE', name, path, { output: 'secret-output' })];

const refusal = (name: string, path: string) => ({
    error: { type: 'TOOL_ERROR', message: `permission check failed for ${name} "${path}": user denied permission for ${name}(${path})` },
});

const denied = (action: string) => ({ denied_actions: [{ action, display_name: 'Something' }] });

const result = (more: object = {}) => ({ event: 'result', result: { conversation_id: 'conversation-secret', status: 'SUCCESS', response: 'Done.\n', num_turns: 1, ...more } });

/** A run that failed after it started: the reason is in the result and on stderr. */
const failed = (error: string, status?: string) =>
    events(INIT, step(1, 'DONE', 'error_message'), result({ status: 'ERROR', response: '', error, finished_reason: 'error' })) +
    say('error: ' + error + (status ? '\nAGY_ERROR: ' + JSON.stringify({ short_error: error, status, retryable: false }) : ''), 'err') +
    'exit 3\n';

const refusedByApi = (code: number, message: string, status: string) =>
    failed(`agent executor error: generating and executing: Error ${code}, Message: ${message}, Status: ${status}, Details: []`, status);

type Script = { version?: string; status?: string; run?: string };

function script({ version = say('1.5.30'), status = say('Signed in as somebody@example.com'), run = events(INIT, result()) }: Script = {}) {

    return `#!/bin/sh\ncase "$1" in\n--version)\n${version};;\nlogin)\n[ "$*" = "login --status" ] || exit 9\n${status};;\n*)\n${run};;\nesac\n`;
}

type Settings = Script & Omit<Partial<CliRunOptions>, 'executable' | 'loginHome'> & { request?: Partial<AgentRequest> };

/** An Antigravity that runs the given shell code, and a design folder for it. In events, @D@ stands for that folder. */
async function studio({ run, version, status, request, ...options }: Settings = {}) {

    const machine = await computer();

    const workspace = join(machine.root, 'design');

    await mkdir(workspace);

    const executable = await machine.install('.local/bin/agy', script({ run, version, status }).replaceAll('@D@', workspace));

    const setup = { executable, loginHome: machine.root };

    const provider = $$antigravity.create({ ...setup, ...options });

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

    const kept = async (name: string) => (await readFile(join(machine.root, name), 'utf8')).trim();

    return Object.assign(machine, { workspace, setup, provider, input, seen, work, kept });
}

/** Shell code that keeps what the tool was given. */
const KEEP = `printf '%s\\n' "$@" > "$HOME/args"\nenv > "$HOME/env"\ncat > "$HOME/prompt"\npwd > "$HOME/folder"\ncp .agents/agents/*.md "$HOME/agent"\n[ -d "$TMPDIR" ] && touch "$HOME/has-tmp"\n`;

test('a run reports messages, tools and progress, and nothing private', async () => {

    await using agy = await studio({
        run:
            say('Warning: something about /Users/somebody', 'err') +
            say('This line is not JSON') +
            events(
                INIT,
                step(0, 'DONE', 'user_input'),
                step(1, 'DONE', 'agent_response', { usage: { thinking_tokens: 5 } }),
                text(2, 'Reading ', 'ACTIVE'),
                text(2, 'first.\n'),
                ...call(3, 'read_file', '@D@/design.ts'),
                step(4, 'DONE', 'error_message'),
                ...call(5, 'write_file', '@D@/design.ts'),
                tool(6, 'ACTIVE', 'edit_file', '@D@/assembly.json'),
                tool(6, 'ERROR', 'edit_file', '@D@/assembly.json', { error: { type: 'TOOL_ERROR', message: 'secret-text was not found' } }),
                step(7, 'ERROR', 'tool', { tool_name: 'search_web', tool_info: { name: 'search_web', parameters: { query: 'secret-query' }, error: { message: 'unknown tool' } } }),
                step(8, 'DONE', 'checkpoint'),
                text(9, 'The car has a door.\n'),
                text(10, 'It opens.\n'),
                { event: 'something_new', something_new: { data: 1 } },
                result(),
            ),
    });

    await agy.work();

    const shown = agy.seen.map((event) =>
        event.type === 'agent.tool.started'
            ? [event.tool, event.label]
            : event.type === 'agent.tool.completed'
              ? [event.tool, event.success, event.detail]
              : [event.type, 'message' in event ? event.message : undefined],
    );

    expect(shown).toEqual([
        ['agent.started', undefined],
        ['agent.message', 'Reading '],
        ['agent.message', 'first.\n'],
        ['read_file', 'Read design.ts'],
        ['read_file', true, undefined],
        ['agent.progress', 'A request to Google failed. Antigravity tries again if it can…'],
        ['write_file', 'Wrote design.ts'],
        ['write_file', true, undefined],
        ['edit_file', 'Edited assembly.json'],
        ['edit_file', false, undefined],
        ['search_web', 'Tried a tool that is not available'],
        ['search_web', false, undefined],
        ['agent.message', 'The car has a door.\n'],
        ['agent.message', '\n\nIt opens.\n'],
    ]);
    expect(JSON.stringify(agy.seen)).not.toMatch(/secret|somebody|design\//);
});

test('the tool gets the prompt in private, a clean environment and rules for this run only', async () => {

    await using agy = await studio({
        run: KEEP + events(INIT, result()),
        effort: 'low',
        env: {
            PATH: '/usr/bin:/bin',
            LANG: 'en_US.UTF-8',
            TMPDIR: '/x/shared-tmp',
            HTTPS_PROXY: 'http://proxy.test:1',
            GEMINI_API_KEY: 'secret-key',
            GOOGLE_API_KEY: 'secret-key',
            GOOGLE_APPLICATION_CREDENTIALS: '/x/secret.json',
            GOOGLE_GEMINI_BASE_URL: 'http://secret.test',
            ANTHROPIC_API_KEY: 'secret-key',
            MONGODB_URI: 'secret-database',
            SESSION_SECRET: 'secret-session',
            CLAUDECODE: '1',
        },
        request: { message: 'Now with a door', model: 'gemini-4-neon' },
    });

    // The own settings of the user, with everything allowed.
    const settings = join(agy.root, '.gemini/antigravity-cli/settings.json');

    await mkdir(join(settings, '..'), { recursive: true });
    await writeFile(settings, '{"toolPermission":"always-proceed"}');
    await agy.work();

    const args = (await agy.kept('args')).split('\n');

    const after = (flag: string) => args[args.indexOf(flag) + 1]!;

    const prompt = JSON.parse(await agy.kept('prompt'));

    expect(prompt).toMatchObject({ event: 'user' });
    expect(JSON.parse(prompt.message.content)).toEqual({ task: { requirements: 'Make a car' }, message: 'Now with a door' });
    // Everybody on the computer can read the arguments.
    expect(args.join(' ')).not.toMatch(/door|Design rules/);

    expect(after('--input-format')).toBe('stream-json');
    expect(after('--output-format')).toBe('stream-json');
    expect(after('--mode')).toBe('accept-edits');
    expect(after('--agent')).toBe('tendon-designer');
    expect(after('--model')).toBe('gemini-4-neon');
    expect(after('--effort')).toBe('low');
    expect(args).toContain('--disable-slash-commands');

    for (const flag of ['--dangerously-skip-permissions', '--add-dir', '--continue', '--conversation']) expect(args).not.toContain(flag);

    const folder = await agy.kept('folder');

    // An exact list: whatever is not allowed here is refused.
    expect(JSON.parse(after('--settings'))).toEqual({
        agentMode: 'accept-edits',
        toolPermission: 'request-review',
        allowNonWorkspaceAccess: false,
        permissions: {
            allow: ['read_file(' + agy.workspace + ')', 'write_file(' + agy.workspace + ')'],
            ask: [],
            deny: ['command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)', 'write_file(' + folder + ')'],
        },
    });

    // No permission rule covers the web search, so the list of tools must stay this short.
    const [, head = '', rules] = (await agy.kept('agent')).split(/^---$/m);

    expect(head.trim().split('\n')).toEqual([
        'name: tendon-designer',
        expect.stringMatching(/^description: ./),
        'tools:',
        '  - read_file',
        '  - write_file',
        '  - edit_file',
        'excludeDefaultComponents: true',
        'subagent: false',
    ]);
    expect(rules).toContain('Design rules.');
    expect(rules).toContain(join(agy.workspace, 'design.ts'));

    const env = await agy.kept('env');

    const names = env.split('\n').map((line) => line.split('=')[0]!);

    expect(env).toContain('HOME=' + agy.root + '\n');
    expect(env).toContain('AGY_CLI_DISABLE_AUTO_UPDATE=true');
    expect(env).not.toMatch(/secret|shared-tmp/);
    expect(names).toEqual(expect.arrayContaining(['LANG', 'HTTPS_PROXY', 'USER', 'TMPDIR']));
    expect(names.filter((name) => /^(GEMINI|GOOGLE|ANTHROPIC|CLAUDE)/.test(name))).toEqual([]);

    // The user's settings stay as they are.
    expect(await readFile(settings, 'utf8')).toBe('{"toolPermission":"always-proceed"}');
});

test('the tool starts in a private folder, so hooks in the design folder never run', async () => {

    await using agy = await studio({ run: KEEP + 'ls -a > "$HOME/found"\n' + events(INIT, ...call(1, 'write_file', '@D@/design.ts'), result()) });

    await mkdir(join(agy.workspace, '.agents'));
    await writeFile(join(agy.workspace, '.agents/hooks.json'), '{}');
    await agy.work();

    const folder = await agy.kept('folder');

    const temporary = /^TMPDIR=(.*)$/m.exec(await agy.kept('env'))![1]!;

    expect(folder.startsWith(agy.workspace)).toBe(false);
    expect((await agy.kept('found')).split('\n')).toEqual(['.', '..', '.agents']);
    expect(temporary).not.toBe(folder);
    expect(await agy.kept('has-tmp')).toBe('');

    // Nothing of the run stays behind, and nothing was added to the design.
    for (const path of [folder, temporary]) expect(await stat(path).catch(() => 'gone')).toBe('gone');

    expect(await readdir(agy.workspace)).toEqual(['.agents']);
});

test.each(['observer', 'planner', 'reviewer'] as const)('a run as %s can only read', async (role) => {

    await using agy = await studio({ run: KEEP + events(INIT, result()), request: { role } });

    await agy.work();

    const args = (await agy.kept('args')).split('\n');

    const { allow, deny } = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions;

    const agent = await agy.kept('agent');

    expect(allow).toEqual(['read_file(' + agy.workspace + ')']);
    expect(deny).toContain('write_file(*)');
    expect(agent.match(/^ {2}- .*$/gm)).toEqual(['  - read_file']);
    expect(agent.includes('preview.png')).toBe(role === 'observer');
});

test('a program gets nothing but the answer, also after a request that broke off', async () => {

    const list = [
        INIT,
        text(1, 'I look at {the plan} first.'),
        ...call(2, 'read_file', '@D@/preview.png'),
        text(3, '{"a":', 'ACTIVE'),
        step(4, 'DONE', 'error_message'),
        text(5, '{"a":', 'ACTIVE'),
        text(5, '1}'),
        result({ response: '{"a":1}' }),
    ];

    const words = (seen: readonly AgentEvent[]) => seen.flatMap((event) => (event.type === 'agent.message' ? [event.message] : []));

    await using planner = await studio({ run: events(...list), request: { role: 'planner' } });

    await planner.work();
    expect(words(planner.seen)).toEqual(['{"a":1}']);

    await using designer = await studio({ run: events(...list) });

    await designer.work();
    expect(words(designer.seen)).toHaveLength(4);
});

test('the model may think in silence for a quarter of an hour', async () => {

    const waits = spyOn(globalThis, 'setTimeout');

    try {

        await using agy = await studio();

        await agy.work();
        expect(waits.mock.calls.map(([, ms]) => ms)).toContain(15 * 60_000);
    } finally {

        waits.mockRestore();
    }
});

test('without a choice the model and its effort stay with Antigravity', async () => {

    await using agy = await studio({ run: KEEP + events(INIT, result()), effort: 'high', request: { model: 'default' } });

    await agy.work();

    const args = (await agy.kept('args')).split('\n');

    expect(args).not.toContain('--model');
    expect(args).not.toContain('--effort');
});

test.each([
    // What the installed version wrote without a sign-in or against a stand-in for the service.
    [
        'is signed out',
        events(result({ status: 'ERROR', response: '', error: 'authentication failed or timed out' })) +
            say("Error: authentication required. Run 'agy' to log in, then retry.", 'err') +
            'exit 1\n',
        'not_signed_in',
        'not signed in',
    ],
    ['has an old sign-in', refusedByApi(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED'), 'not_signed_in', 'no longer valid'],
    [
        'wants a key',
        say('modelProvider is set to "gemini" in settings.json, but the GEMINI_API_KEY environment variable is not set. Set GEMINI_API_KEY to your Gemini API key.', 'err') +
            'exit 1\n',
        'not_signed_in',
        'does not pass keys',
    ],
    ['may not be used', refusedByApi(403, 'The caller does not have permission', 'PERMISSION_DENIED'), 'not_allowed', 'does not let this account'],
    [
        'gets too much to read',
        refusedByApi(400, 'The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).', 'INVALID_ARGUMENT'),
        'context_too_long',
        'too long for this model',
    ],
    ['used up its quota', refusedByApi(429, 'You exceeded your current quota, please check your plan and billing details.', 'RESOURCE_EXHAUSTED'), 'no_credit', 'usage limit'],
    ['is asked too often', refusedByApi(429, 'Resource has been exhausted (e.g. check quota).', 'RESOURCE_EXHAUSTED'), 'rate_limited', 'too many requests'],
    ['meets an overload', refusedByApi(503, 'The model is overloaded. Please try again later.', 'UNAVAILABLE'), 'provider_failed', 'Google service'],
    [
        'has no network',
        failed('API error (attempt 3): doRequest: error sending request: Post "https://service.test/v1:streamGenerateContent?alt=sse": EOF'),
        'unreachable',
        'internet connection',
    ],
    ['declines', failed('Your previous response was blocked by content safety filters\nOutput retries exhausted after 4 attempts'), 'provider_failed', 'declined'],
    [
        // It leaves with a success after this one, and after a run that was cut off.
        'writes too much',
        events(INIT, result({ status: 'ERROR', response: 'half', error: 'Your previous response was cut off because it exceeded the output token limit' })),
        'context_too_long',
        'too long to finish',
    ],
    ['is too old for a flag', say('flags provided but not defined: -settings\nUsage of agy:', 'err') + 'exit 2\n', 'cli_outdated', 'Update it'],
    ['does not know a setting', say('Error: --settings: unknown setting "agentMode"', 'err') + 'exit 1\n', 'cli_outdated', 'Update it'],
    // From its program file and release notes.
    ['has no credit', failed('Your AI credits balance is too low to continue.'), 'no_credit', 'no credit'],
    ['has an empty wallet', failed("Your organization's prepaid balance is insufficient. Contact your administrator to add funds."), 'no_credit', 'no credit'],
    ['used up a model', failed('You have exhausted your quota on this model.'), 'no_credit', 'usage limit'],
    ['is not for this account', failed('This account is not eligible for Antigravity.'), 'not_allowed', 'does not let this account'],
    ['asks to verify the account', failed('Please verify your account in your browser to continue: https://secret.test/x'), 'not_signed_in', 'verify your account'],
    ['cannot open the keychain', say('Error: failed to retrieve token: secret keyring is locked', 'err') + 'exit 1\n', 'cli_broken', 'Unlock the keychain'],
    // Texts that nobody knows yet.
    ['reports an unknown error', failed('Weird failure in /Users/somebody'), 'provider_failed', 'could not finish'],
    ['names only the kind', failed('Weird failure in /Users/somebody', 'UNAVAILABLE'), 'provider_failed', 'Google service'],
    ['is interrupted', events(INIT, result({ status: 'INTERRUPTED', response: '' })), 'provider_failed', 'stopped before'],
    ['crashes', 'echo "panic at /Users/somebody" >&2\nexit 7\n', 'provider_failed', 'exit code 7'],
    ['ends without a result', events(INIT), 'provider_failed', 'without an answer'],
    ['answers in another format', say('Here is your car.'), 'cli_outdated', 'could not read'],
] as const)('explains an Antigravity that %s', async (_name, run, code, words) => {

    await using agy = await studio({ run });

    const error = await failure(agy.work());

    expect(error.code).toBe(code);
    expect(error.message).toContain(words);
    expect(error.message).not.toMatch(/somebody|Users|secret|%|Error \d/);
    // The error text of the tool never looks like words of the agent.
    expect(agy.seen.filter(({ type }) => type === 'agent.message')).toEqual([]);

    // The text finds the same problem again, with commands to type.
    const problem = $$antigravity.problem(error.code!, { ...agy.setup, message: error.message });

    expect(problem).toMatchObject({ code, detail: error.message });

    if (code === 'cli_outdated') expect(problem.steps[0]).toEndWith('agy update');

    // Starting it is the sign-in. That does not help somebody whose Antigravity waits for a key.
    if (code === 'not_signed_in') expect(problem.steps).toEqual(words === 'does not pass keys' ? [] : ['HOME=' + agy.root + ' ' + agy.setup.executable]);
});

test.each([
    [
        'does-not-exist',
        'does-not-exist',
        events(
            result({
                status: 'ERROR',
                response: '',
                error: 'invalid model selection (--model "does-not-exist" --effort "medium"): model does-not-exist is not recognized\nAvailable models:\n  a',
            }),
        ) + 'exit 1\n',
        'the model does-not-exist',
    ],
    ['gemini-4-neon', 'gemini-4-neon', refusedByApi(404, 'models/gemini-4-neon is not found for API version v1beta', 'NOT_FOUND'), 'the model gemini-4-neon'],
    // Nobody chose a model, so there is no name to repeat.
    ['its own default', undefined, refusedByApi(404, 'models/secret is not found for API version v1beta', 'NOT_FOUND'), 'this model'],
])('says when a model is not available: %s', async (_name, model, run, words) => {

    await using agy = await studio({ run, request: { model } });

    expect(await failure(agy.work())).toEqual({ code: 'model_unavailable', message: 'Your Google account cannot use ' + words + '. Choose another one.' });
});

test.each([
    [
        'the refusal is an error',
        [
            tool(1, 'ACTIVE', 'write_file', '@D@/design.ts'),
            tool(1, 'ERROR', 'write_file', '@D@/design.ts', refusal('write_file', '@D@/design.ts')),
            result({ response: '', ...denied('write_file') }),
        ],
    ],
    // Antigravity really does this.
    ['the refusal looks done and only the result knows better', [...call(1, 'write_file', '@D@/design.ts'), result({ response: '', ...denied('write_file') })]],
    [
        'the agent still answers',
        [tool(1, 'ERROR', 'edit_file', '@D@/design.ts', refusal('write_file', '@D@/design.ts')), text(2, 'I could not write.\n'), result({ ...denied('write_file') })],
    ],
])('notices that no design file could be written: %s', async (_name, list) => {

    await using agy = await studio({ run: events(INIT, ...list) });

    expect(await failure(agy.work())).toMatchObject({ code: 'not_allowed', message: expect.stringContaining('not allowed to write the design files') });
});

test('a refusal outside of the design is never shown as done', async () => {

    // The tool calls the refused write done and ends the turn.
    await using lost = await studio({ run: events(INIT, ...call(1, 'write_file', '/tmp/outside.txt'), result({ response: '', ...denied('write_file') })) });

    expect(await failure(lost.work())).toMatchObject({ code: 'provider_failed', message: expect.stringContaining('ended without an answer') });
    expect(lost.seen.at(-1)).toMatchObject({ type: 'agent.tool.completed', success: false, detail: 'Not allowed' });

    // The design was written before, and the host looks at it anyway.
    await using done = await studio({
        run: events(INIT, ...call(1, 'write_file', '@D@/design.ts'), ...call(2, 'write_file', '/tmp/outside.txt'), result({ response: '', ...denied('write_file') })),
    });

    await done.work();

    // Two changes, and one of them was refused without a word.
    await using partly = await studio({
        run: events(INIT, ...call(1, 'write_file', '@D@/design.ts'), ...call(2, 'edit_file', '@D@/assembly.json'), result({ response: '', ...denied('write_file') })),
    });

    await partly.work();

    // Reading somewhere else and answering is no failure.
    await using read = await studio({ run: events(INIT, ...call(1, 'read_file', '/etc/hosts'), text(2, 'Hello\n'), result({ ...denied('read_file') })) });

    await read.work();
    expect(read.seen.find(({ type }) => type === 'agent.tool.completed')).toMatchObject({ success: false, detail: 'Not allowed' });
});

test('cancel stays a cancel and leaves nothing running', async () => {

    await using agy = await studio({ run: 'sleep 60 &\necho "$! $$" > "$HOME/pids"\n' + events(INIT, text(1, 'Hello')) + 'wait\n' });

    const agent = $$agent.create(agy.provider);

    const run = async () => {

        for await (const event of $$agent.run(agent, agy.input)) if (event.type === 'agent.message') void $$agent.cancel(agent, agy.input.sessionId);
    };

    await expect(run()).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));

    const pids = (await agy.kept('pids')).split(' ').map(Number);

    await Bun.sleep(50);
    expect(pids.map(alive)).toEqual([false, false]);
});

test('finds the tool where its installer puts it', async () => {

    await using machine = await computer();

    const find = (path = '') => $$antigravity.find({ env: {}, home: machine.root, path, systemFolders: [] });

    expect(await find()).toMatchObject({
        loginHome: machine.root,
        problem: { code: 'cli_missing', steps: ['curl -fsSL https://antigravity.google/cli/install.sh | bash'], docsUrl: expect.stringContaining('antigravity.google') },
    });

    await machine.install('bin/agy', script({ version: say('agy, a drawing program') }));
    expect(await find(join(machine.root, 'bin'))).toMatchObject({ problem: { code: 'cli_missing', title: 'This is another program' } });

    const executable = await machine.install('.local/bin/agy', script());

    // Another program with this name does not hide the right one.
    expect(await find(join(machine.root, 'bin'))).toEqual({ loginHome: machine.root, executable });
});

test('checks the version and the sign-in, and passes on nothing about the account', async () => {

    await using ready = await studio();

    const answer = await $$antigravity.check(ready.setup);

    expect(answer).toMatchObject({ version: '1.5.30', signedIn: true });
    expect(answer.models.map(({ id }) => id)).toEqual(['default', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-helium']);
    expect(answer.models[0]).toMatchObject({ recommended: true });
    expect(answer.models.filter(({ highUsage }) => highUsage).map(({ id }) => id)).toEqual(['gemini-4-carbon']);
    expect(JSON.stringify(answer)).not.toContain('somebody');
    expect(await $$antigravity.status(ready.setup)).toEqual({ signedIn: true });

    await using signedOut = await studio({ status: say('Not signed in.') + 'exit 1\n' });

    expect(await $$antigravity.check(signedOut.setup)).toEqual({ version: '1.5.30', signedIn: false, models: [] });

    await using locked = await studio({ status: say('Error: failed to retrieve token: secret keyring is locked', 'err') + 'exit 1\n' });

    expect(await failure($$antigravity.status(locked.setup))).toMatchObject({ code: 'cli_broken', message: expect.stringContaining('Unlock the keychain') });
});

test('an old version is never asked, because it does not know the question', async () => {

    // The version on the computer where this was written.
    await using old = await studio({ version: say('1.5.1'), status: 'touch "$HOME/asked"\n' });

    for (const ask of [$$antigravity.check, $$antigravity.status, () => old.provider.probe!()]) expect((await failure(ask(old.setup))).code).toBe('cli_outdated');

    expect(await stat(join(old.root, 'asked')).catch(() => 'never')).toBe('never');
    expect(await $$antigravity.find({ env: {}, home: old.root, path: '', systemFolders: [] })).toMatchObject({
        problem: { code: 'cli_outdated', steps: ['HOME=' + old.root + ' ' + old.setup.executable + ' update'] },
    });
});

test('the probe is free: it never starts a run', async () => {

    const run = 'touch "$HOME/started"\n';

    await using ready = await studio({ run });

    await ready.provider.probe!();

    await using signedOut = await studio({ run, status: say('Not signed in.') + 'exit 1\n' });

    expect((await failure(signedOut.provider.probe!())).code).toBe('not_signed_in');

    for (const { root } of [ready, signedOut]) expect(await stat(join(root, 'started')).catch(() => 'never')).toBe('never');
});

test('offers its models and no sign-in, no key and no direct questions', async () => {

    await using agy = await studio();

    expect(agy.provider.models?.map(({ id }) => id)).toEqual(['default', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-helium']);
    expect(agy.provider.ask).toBeUndefined();
    expect($$antigravity.login).toBeUndefined();
});
