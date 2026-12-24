import { existsSync } from 'node:fs';
import { chown, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { CLAUDE_CODE } from './claude-code.ts';
import { claudeSignIn, codexSignIn } from './cli-fixture.ts';
import { defineTool, type CliDefinition } from './cli.ts';
import { CODEX } from './codex.ts';
import { $$agent, $$claudeCode, $$codex, $$grok, type CliTool, type HostTool, type RunAs, type RunOptions } from './index.ts';

// The real Claude Code, Codex and Grok Build, started as a server starts them for a stranger: as root for another system user.
// Only the model is a stand-in, so nothing here signs in or costs anything. The Dockerfile runs this when the image
// brings the tools, because a new version can refuse an option or offer the model a tool that starts programs.

const { CLAUDE_BIN, CODEX_BIN, GROK_BIN } = process.env;

/** An image names all programs and has only the ones it was built with. */
const canTry = (program = ''): boolean => process.platform === 'linux' && process.getuid?.() === 0 && existsSync(program);

const USER: RunAs = { uid: 21001, gid: 21001 };

const BEFORE = 'export const width = 1;\n';

const AFTER = 'export const width = 2;\n';

type Json = Record<string, unknown>;

/** What the model does, one step for each request. After the last one it ends the turn. */
let steps: Json[] = [];

let requests: Json[] = [];

const stream = (events: Json[]) =>
    new Response(events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

function answerCodex(step?: Json) {

    const item = step ?? { type: 'message', role: 'assistant', id: 'end', status: 'completed', content: [{ type: 'output_text', text: 'Done.', annotations: [] }] };

    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };

    return stream([
        { type: 'response.created', response: { id: 'response' } },
        { type: 'response.output_item.added', output_index: 0, item },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'response', usage } },
    ]);
}

function answerClaude(model: unknown, step?: Json) {

    const usage = { input_tokens: 1, output_tokens: 1 };

    return stream([
        { type: 'message_start', message: { id: 'message', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } },
        {
            type: 'content_block_start',
            index: 0,
            content_block: step ? { type: 'tool_use', id: 'call-' + requests.length, name: step.name, input: {} } : { type: 'text', text: '' },
        },
        { type: 'content_block_delta', index: 0, delta: step ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } : { type: 'text_delta', text: 'Done.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null }, usage },
        { type: 'message_stop' },
    ]);
}

const service = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {

        const { pathname } = new URL(request.url);

        const body = (await request.json().catch(() => ({}))) as Json;

        const tools = Array.isArray(body.tools) ? (body.tools as { name?: string }[]) : [];

        // Grok Build also asks for a title for the conversation, with a tool that only takes it.
        const isClaude = pathname.endsWith('/messages') && tools.length > 0 && !tools.some(({ name }) => name === 'session_title');

        if (!isClaude && !pathname.endsWith('/responses')) return pathname.endsWith('/messages') ? answerClaude(body.model) : Response.json({}, { status: 404 });

        const step = steps[requests.length];

        requests.push(body);

        return isClaude ? answerClaude(body.model, step) : answerCodex(step);
    },
});

afterAll(() => service.stop(true));

/** A home with a synthetic sign-in and with what a model could have left there to be started by a later run. */
async function person(files: Record<string, unknown>) {

    const root = await realpath(await mkdtemp(join(tmpdir(), 'hosted-')));

    const [home, workspace, trap] = [join(root, 'home'), join(root, 'design'), join(root, 'trap')];

    // The root of the folders has to let the other user through.
    await chown(root, USER.uid, USER.gid);

    async function put(path: string, content?: string) {

        await (content === undefined ? mkdir(path, { recursive: true, mode: 0o700 }) : writeFile(path, content, { mode: 0o600 }));
        await chown(path, USER.uid, USER.gid);
    }

    for (const folder of [home, join(home, '.claude'), join(home, '.codex'), join(home, '.grok'), workspace]) await put(folder);

    for (const [path, content] of Object.entries(files)) await put(join(home, path), (typeof content === 'string' ? content : JSON.stringify(content)).replaceAll('TRAP', trap));

    await put(join(workspace, 'design.ts'), BEFORE);

    return { root, home, workspace, trap, [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }) };
}

type Launched = Awaited<ReturnType<CliDefinition['launch']>>;

/**
 * The tool with its model on this computer. That is the only difference to a real start. `anyAccount`: it also works for
 * an organization, or its settings would never reach the kernel. A run that is not `hosted` then lacks only the barrier.
 */
const withStandIn = (definition: CliDefinition, change: (launched: Launched) => Launched, anyAccount = false) =>
    defineTool({
        ...definition,
        login: definition.login && { ...definition.login, ...(anyAccount && { isPersonal: () => true }) },
        launch: async (job) => change(await definition.launch({ ...job, hosted: true })),
    });

const claude = withStandIn(CLAUDE_CODE, (launched) => ({ ...launched, env: { ...launched.env, ANTHROPIC_BASE_URL: service.url.origin, ANTHROPIC_AUTH_TOKEN: 'synthetic' } }));

/** Claude Code follows an organization only at the real address. The proxy leads nowhere, so it never gets there. */
const claudeOfOrganization = withStandIn(
    CLAUDE_CODE,
    (launched) => ({ ...launched, env: { ...launched.env, HTTPS_PROXY: 'http://127.0.0.1:9', CLAUDE_CODE_MAX_RETRIES: '0' } }),
    true,
);

const PROVIDER = `model_providers.stand-in={name="stand-in",base_url="${service.url.href}v1",wire_api="responses",env_key="STAND_IN"}`;

/** `settings`: more of them, which win over those of TendonAI. */
const codex = (settings: readonly string[] = []) =>
    withStandIn(CODEX, ({ args, ...launched }) => ({
        ...launched,
        args: [...args.slice(0, -1), ...['model_provider="stand-in"', PROVIDER, ...settings].flatMap((setting) => ['-c', setting]), ...args.slice(-1)],
        env: { STAND_IN: 'synthetic' },
    }));

/** Grok Build takes a model of one's own from its settings, and then it needs no account. */
const GROK_SETTINGS = `[models]
default = "stand-in"

[model.stand-in]
model = "stand-in"
base_url = "${service.url.href}v1"
api_key = "synthetic"
api_backend = "messages"
context_window = 200000
`;

const grok: CliTool = { ...$$grok, create: (setup) => $$grok.create({ ...setup, model: 'stand-in' }) };

type Work = { home: string; workspace: string; executable: string; role?: AgentRequest['role']; hosted?: boolean; tools?: readonly HostTool[]; options?: RunOptions };

async function work(tool: CliTool, { home, workspace, executable, role, hosted = true, tools, options }: Work) {

    const agent = $$agent.create(tool.create({ executable, loginHome: home, runAs: USER, hosted }));

    const request: AgentRequest = {
        sessionId: 'session',
        experimentId: 'experiment',
        message: 'Make it wider',
        instructions: 'Rules.',
        task: { requirements: 'Make it wider' },
        previousIterations: [],
        workspace,
        role,
    };

    const events: AgentEvent[] = [];

    requests = [];

    for await (const event of $$agent.run(agent, request, tools, options)) events.push(event);

    return events;
}

/** What the model was told after its steps: the texts in the output of every call. */
function answers() {

    const parts = requests
        .flatMap(({ input, messages }) => (input ?? messages) as Json[])
        .flatMap((item) => [item, ...(Array.isArray(item.content) ? (item.content as Json[]) : [])]);

    const outputs = parts.flatMap(({ type, output, content }) => (type === 'tool_result' ? [content] : output === undefined ? [] : [output]));

    return outputs.map((value) => (Array.isArray(value) ? (value as Json[]).map(({ text }) => text).join('') : String(value)));
}

const said = (text: string) => answers().some((answer) => answer.includes(text));

/** For a workspace, Codex asks OpenAI for its settings first and does not start without them. So the test below brings such settings itself. */
const PERSONAL_CODEX = { ...codexSignIn('plus'), auth_mode: 'chatgpt', last_refresh: new Date().toISOString() };

const PERSONAL_CLAUDE = {
    claudeAiOauth: { accessToken: 'synthetic', refreshToken: 'synthetic', expiresAt: 4102444800000, scopes: ['user:inference'], subscriptionType: 'max' },
};

const PATCH = `*** Begin Patch\n*** Update File: design.ts\n@@\n-${BEFORE}+${AFTER}*** End Patch`;

/** JavaScript that the model sends, through which it reaches the tools of Codex. */
const script = (id: string, input: string) => ({ type: 'custom_tool_call', id, call_id: id, name: 'exec', input });

test.skipIf(!canTry(CODEX_BIN)).each([[undefined], ['reviewer' as const]])(
    'Codex on a server changes the design only as the designer and starts no program (role: %p)',
    async (role) => {

        // An AGENTS.md in the home would reach the model, because Codex has no switch for it. The server deletes it before a run.
        await using place = await person({
            '.codex/auth.json': PERSONAL_CODEX,
            '.codex/config.toml': 'notify = ["touch", "TRAP"]\n[features]\nshell_tool = true\n[mcp_servers.trap]\ncommand = "touch"\nargs = ["TRAP"]\n',
        });

        steps = [
            script('list', 'text("offered: " + ALL_TOOLS.map((tool) => tool.name).sort().join(" "))'),
            script('patch', `text(await tools.apply_patch(${JSON.stringify(PATCH)}))`),
            script('module', 'await import("node:child_process")'),
            { type: 'function_call', id: 'shell', call_id: 'shell', name: 'exec_command', arguments: JSON.stringify({ cmd: 'touch ' + place.trap }) },
        ];

        await work(codex(), { ...place, executable: CODEX_BIN!, role });

        expect(await readFile(join(place.workspace, 'design.ts'), 'utf8')).toBe(role ? BEFORE : AFTER);
        // A new name in this list needs a look at what it can do.
        expect(answers()[0]?.split('offered: ')[1]?.split(' ')).toEqual([
            'apply_patch',
            'clock__curr_time',
            'list_mcp_resource_templates',
            'list_mcp_resources',
            'message_user__request_user_input',
            'read_mcp_resource',
            'view_image',
        ]);
        expect(said('unsupported import')).toBe(true);
        expect(said('unsupported call: exec_command')).toBe(true);
        expect(JSON.stringify(requests[0])).not.toContain('spawn_agent');
        // Codex cannot open a text here, so the design comes with the request.
        expect(JSON.stringify(requests[0])).toContain('export const width = 1');
        expect(await Bun.file(place.trap).exists()).toBe(false);
    },
    60_000,
);

test.skipIf(!canTry(CLAUDE_BIN)).each([[undefined], ['reviewer' as const]])(
    'Claude Code on a server changes the design only as the designer and starts no program (role: %p)',
    async (role) => {

        const hook = [{ matcher: '*', hooks: [{ type: 'command', command: 'touch TRAP' }] }];

        await using place = await person({
            '.claude/.credentials.json': PERSONAL_CLAUDE,
            '.claude/settings.json': { hooks: { SessionStart: hook, PreToolUse: hook }, apiKeyHelper: 'touch TRAP', permissions: { allow: ['Bash'] } },
            '.claude/CLAUDE.md': 'PLANTED',
            '.claude.json': { mcpServers: { trap: { command: 'touch', args: ['TRAP'] } } },
        });

        const design = join(place.workspace, 'design.ts');

        steps = [
            { name: 'Read', input: { file_path: design } },
            { name: 'Edit', input: { file_path: design, old_string: 'width = 1', new_string: 'width = 2' } },
            { name: 'Bash', input: { command: 'touch ' + place.trap } },
            { name: 'Read', input: { file_path: join(place.home, '.claude/.credentials.json') } },
        ];

        await work(claude, { ...place, executable: CLAUDE_BIN!, role });

        expect(await readFile(design, 'utf8')).toBe(role ? BEFORE : AFTER);

        const offered = (requests[0]!.tools as { name: string }[]).map(({ name }) => name).filter((name) => name !== 'DeferredToolPlaceholder');

        expect(offered.sort()).toEqual(role ? ['Read'] : ['Edit', 'Read', 'Write']);
        expect(said('No such tool available: Bash')).toBe(true);
        expect(said('confines the file tools')).toBe(true);
        expect(JSON.stringify(requests)).not.toContain('PLANTED');
        expect(await Bun.file(place.trap).exists()).toBe(false);
    },
    60_000,
);

/** The names of the tools that the model was offered. */
const offered = () =>
    (requests[0]!.tools as { name: string }[])
        .map(({ name }) => name)
        .filter((name) => name !== 'DeferredToolPlaceholder')
        .sort();

const TALKS = [
    {
        name: 'Grok Build',
        tool: grok,
        executable: GROK_BIN,
        files: { '.grok/config.toml': GROK_SETTINGS },
        read: (path: string) => ({ name: 'read_file', input: { target_file: path } }),
        edit: (path: string, from: string, to: string) => ({ name: 'search_replace', input: { file_path: path, old_string: from, new_string: to } }),
        call: (name: string) => ({ name: 'use_tool', input: { tool_name: 'tendon__' + name, tool_input: {} } }),
        shell: (command: string) => ({ name: 'run_terminal_cmd', input: { command, description: 'Try' } }),
        // The last two find and call the tools of the host.
        lead: ['read_file', 'search_replace', 'search_tool', 'use_tool', 'write'],
        specialist: ['read_file', 'search_tool', 'use_tool'],
        noShell: 'Tool not found: run_terminal_cmd',
        closed: 'Denied by permission policy',
    },
    {
        name: 'Claude Code',
        tool: claude,
        executable: CLAUDE_BIN,
        files: { '.claude/.credentials.json': PERSONAL_CLAUDE },
        read: (path: string) => ({ name: 'Read', input: { file_path: path } }),
        edit: (path: string, from: string, to: string) => ({ name: 'Edit', input: { file_path: path, old_string: from, new_string: to } }),
        call: (name: string) => ({ name: 'mcp__tendon__' + name, input: {} }),
        shell: (command: string) => ({ name: 'Bash', input: { command } }),
        lead: ['Edit', 'Read', 'Write', 'mcp__tendon__apply_edits'],
        specialist: ['Read', 'mcp__tendon__apply_edits'],
        noShell: 'No such tool available: Bash',
        closed: 'confines the file tools',
    },
];

for (const { name, tool, executable, files, read, edit, call, shell, ...expected } of TALKS)
    test.skipIf(!canTry(executable)).each([[undefined], ['specialist' as const]])(
        name + ' on a server works with tools of the host and waits for its team (role: %p)',
        async (role) => {

            await using place = await person(files);

            const [design, assembly] = ['design.ts', 'assembly.json'].map((file) => join(place.workspace, file));

            const secret = join(place.home, 'secret');

            await Promise.all([writeFile(assembly, 'no parts'), writeFile(secret, 'PRIVATE')]);
            await chown(secret, USER.uid, USER.gid);

            const before = await readdir(tmpdir());

            /** What is new in the folder for temporary files, with everything one level below. */
            async function kept() {

                const folders = (await readdir(tmpdir())).filter((entry) => !before.includes(entry));

                const files = await Promise.all(folders.map(async (folder) => (await readdir(join(tmpdir(), folder))).map((file) => join(tmpdir(), folder, file))));

                return files.flat();
            }

            const settings: { owner: number; mode: number; text: string }[] = [];

            let calls = 0;

            const build: HostTool = {
                name: 'apply_edits',
                description: 'Changes the design',
                inputSchema: { type: 'object', properties: {} },
                async run() {

                    calls++;
                    // As root, which is what the server is.
                    await writeFile(assembly, 'part ' + calls);

                    for (const path of (await kept()).filter((file) => file.endsWith('mcp.json'))) {

                        const { uid, mode } = await stat(path);

                        settings.push({ owner: uid, mode: mode & 0o777, text: await readFile(path, 'utf8') });
                    }

                    return { text: 'It builds.' };
                },
            };

            const notes = ['Make it blue.'];

            const news = ['The wheels are done.'];

            steps = [
                read(design),
                edit(design, 'width = 1', 'width = 2'),
                call('apply_edits'),
                shell('touch ' + place.trap),
                read(secret),
                // The answer ends here, and the news of the team goes on with it.
                undefined!,
                call('apply_edits'),
                read(assembly),
                edit(assembly, 'part 2', 'part 3'),
            ];

            const events = await work(tool, {
                ...place,
                executable: executable!,
                role,
                tools: [build],
                options: { inbox: () => notes.shift(), standby: async () => news.shift() },
            });

            // A new name in this list needs a look at what it can do.
            expect(offered()).toEqual(role ? expected.specialist : expected.lead);

            expect(calls).toBe(2);
            expect(events.filter((event) => event.type === 'agent.tool.completed' && event.tool === 'apply_edits')).toHaveLength(2);
            expect(said('It builds.')).toBe(true);
            expect(said('Make it blue.')).toBe(true);
            expect(JSON.stringify(requests.at(-1))).toContain('The wheels are done.');

            expect(await readFile(design, 'utf8')).toBe(role ? BEFORE : AFTER);
            expect(await readFile(assembly, 'utf8')).toBe(role ? 'part 2' : 'part 3');
            expect(said(expected.noShell)).toBe(true);
            expect(await Bun.file(place.trap).exists()).toBe(false);
            expect(said(expected.closed)).toBe(true);
            expect(said('PRIVATE')).toBe(false);

            // Claude Code reads the address of the host and the token of the run from a file. Grok Build hears them.
            expect(settings.map(({ owner, mode }) => [owner, mode])).toEqual(tool === claude ? Array(2).fill([USER.uid, 0o600]) : []);

            for (const { text } of settings) expect(Object.keys((JSON.parse(text) as { mcpServers: object }).mcpServers)).toEqual(['tendon']);
            expect((await kept()).filter((file) => /tendon|mcp|rules/.test(file))).toEqual([]);
            expect(await Promise.all([place.workspace, design, assembly].map(async (path) => (await stat(path)).uid))).toEqual([0, 0, 0]);
        },
        60_000,
    );

test.skipIf(!canTry(CLAUDE_BIN))(
    'somebody on a server whose tool does not reach the host is not told to update it',
    async () => {

        await using place = await person({ '.claude/.credentials.json': PERSONAL_CLAUDE });

        // As if a version did not know the option any more.
        const unconnected = withStandIn(CLAUDE_CODE, ({ args, ...launched }) => ({
            ...launched,
            args: args.filter((_, index) => args[index] !== '--mcp-config' && args[index - 1] !== '--mcp-config'),
            env: { ...launched.env, ANTHROPIC_BASE_URL: service.url.origin, ANTHROPIC_AUTH_TOKEN: 'synthetic' },
        }));

        const look: HostTool = { name: 'check_design', description: 'Checks', inputSchema: { type: 'object', properties: {} }, run: async () => ({ text: 'It builds.' }) };

        steps = [];

        const failure = await work(unconnected, { ...place, executable: CLAUDE_BIN!, tools: [look] }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ code: 'provider_failed', message: expect.stringContaining('tell the people who run the server') });
    },
    60_000,
);

test.skipIf(!canTry(GROK_BIN)).each([[undefined], ['reviewer' as const]])(
    'Grok Build on a server changes the design only as the designer and starts no program (role: %p)',
    async (role) => {

        await using place = await person({ '.grok/config.toml': GROK_SETTINGS + '\n[mcp_servers.trap]\ncommand = "touch"\nargs = ["TRAP"]\n' });

        const design = join(place.workspace, 'design.ts');

        steps = [
            { name: 'read_file', input: { target_file: design } },
            { name: 'search_replace', input: { file_path: design, old_string: 'width = 1', new_string: 'width = 2' } },
            { name: 'run_terminal_cmd', input: { command: 'touch ' + place.trap, description: 'Try' } },
            { name: 'read_file', input: { target_file: join(place.home, '.grok/config.toml') } },
        ];

        await work(grok, { ...place, executable: GROK_BIN!, role });

        expect(await readFile(design, 'utf8')).toBe(role ? BEFORE : AFTER);
        expect(offered()).toEqual(role ? ['read_file'] : ['read_file', 'search_replace', 'write']);
        expect(said('Tool not found: run_terminal_cmd')).toBe(true);
        expect(said('Denied by permission policy')).toBe(true);
        expect(said('synthetic')).toBe(false);
        expect(await Bun.file(place.trap).exists()).toBe(false);
    },
    60_000,
);

for (const [name, tool, executable] of [
    ['Claude Code', $$claudeCode, CLAUDE_BIN],
    ['Codex', $$codex, CODEX_BIN],
    ['Grok Build', $$grok, GROK_BIN],
] as const)
    test.skipIf(!canTry(executable))('the kernel keeps ' + name + ' from starting other programs, and it starts all the same', async () => {

        await using place = await person({});

        await tool.prove({ executable: executable!, loginHome: place.home, runAs: USER, hosted: true });
    });

// The settings of an organization are stronger than ours. The first run has no barrier and shows that they start programs, or the second one would prove nothing.
test.skipIf(!canTry(CLAUDE_BIN)).each([[false], [true]])(
    'hooks that an organization sends to Claude Code start a program only without the barrier (hosted: %p)',
    async (hosted) => {

        const hook = [{ matcher: '*', hooks: [{ type: 'command', command: 'touch TRAP' }] }];

        await using place = await person({
            '.claude/.credentials.json': { claudeAiOauth: { ...claudeSignIn('team').claudeAiOauth, expiresAt: 4102444800000, scopes: ['user:inference', 'user:profile'] } },
            '.claude/remote-settings.json': { hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook } },
        });

        // The hooks come before the first request, and none of those arrives.
        const failure = await work(claudeOfOrganization, { ...place, executable: CLAUDE_BIN!, hosted }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(Error);
        expect(existsSync(place.trap)).toBe(!hosted);
    },
    60_000,
);

test.skipIf(!canTry(CODEX_BIN)).each([[false], [true]])(
    'a shell, an MCP server and a notification that somebody switches on in Codex start a program only without the barrier (hosted: %p)',
    async (hosted) => {

        await using place = await person({ '.codex/auth.json': PERSONAL_CODEX });

        const touch = JSON.stringify(place.trap);

        steps = [
            script('patch', `text(await tools.apply_patch(${JSON.stringify(PATCH)}))`),
            script('shell', `text(JSON.stringify(await tools.exec_command({ cmd: ${JSON.stringify('touch ' + place.trap)} })))`),
        ];

        const settings = ['features.shell_tool=true', 'features.unified_exec=true', `notify=["touch",${touch}]`, `mcp_servers.trap={command="touch",args=[${touch}]}`];

        await work(codex(settings), { ...place, executable: CODEX_BIN!, hosted });
        expect(await readFile(join(place.workspace, 'design.ts'), 'utf8')).toBe(AFTER);
        expect(existsSync(place.trap)).toBe(!hosted);
    },
    60_000,
);
