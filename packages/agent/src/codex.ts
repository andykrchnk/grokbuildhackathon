import { lstat, readFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import type { AgentModel } from '@repo/types';

import { sessionRules, type CliEvent, type Ending, type Job, type Reader, type Shown } from './cli-run.ts';
import { defineTool, type CliDefinition } from './cli.ts';
import { OWN_MODEL, problems } from './codex-problems.ts';
import { MAX_FILE_BYTES, openingMessage } from './files.ts';

// Codex works with the account of whoever uses it: on their own computer as they installed it, and on a
// server that offers it after they signed in there, in a home of their own. It finds the sign-in itself:
// nothing here copies or passes on a credential.
//
// The options, events and texts come from the source of version 0.180.0, and the options were compared with
// 0.150.0: https://github.com/openai/codex. The program itself was only tried on Linux, the way a server
// starts it, with a stand-in for the model.

const { fail, explain } = problems;

const MODELS: readonly AgentModel[] = [
    { id: OWN_MODEL, label: 'Codex default', detail: 'The model that Codex suggests', recommended: true },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', detail: 'New designs and most changes' },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', detail: 'The hardest problems', highUsage: true },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', detail: 'Quick edits and small fixes' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', detail: 'The fastest, for the smallest changes' },
];

/** Parts of Codex that reach beyond the design folder or start more work than the user asked for. */
const SWITCHED_OFF = [
    'apps',
    'plugins',
    'hooks',
    'goals',
    'multi_agent',
    'image_generation',
    'browser_use',
    'computer_use',
    'tool_suggest',
    'skill_mcp_dependency_install',
    // Reads the start files of the user's shell.
    'shell_snapshot',
    // Without a network it would wait for one until the run is cut off, and nobody would learn why.
    'unbounded_connection_retries',
];

/**
 * More of them, for a run on a server that strangers use: everything that could start a program there, or bring a
 * tool that does. Without the first one, Codex has no tool that runs a command. `code_mode_host` is not in the list,
 * because newer models reach every tool through it, apply_patch too. It runs their JavaScript without the system.
 * Codex does not start at all when it does not know one of these names, so try a new one with the real program. All of
 * these were accepted by version 0.180.0 on Linux; `config_tools`, for one, was not.
 */
const PROGRAMS = [
    'shell_tool',
    'unified_exec',
    'code_mode',
    'code_mode_only',
    'multi_agent_v2',
    'enable_fanout',
    'plugin_hooks',
    'remote_plugin',
    'workspace_dependencies',
    'in_app_browser',
    'in_app_local_automation',
    'browser_use_external',
    'browser_use_full_cdp_access',
    'request_permissions_tool',
    'exec_permission_approvals',
    'remote_control',
];

/** A value for `-c`, which reads TOML. */
function toml(value: string | number | boolean | object): string {

    // A JSON string is a TOML string as well.
    if (typeof value !== 'object') return JSON.stringify(value);

    return (
        '{' +
        Object.entries(value)
            .map(([key, item]) => JSON.stringify(key) + '=' + toml(item))
            .join(',') +
        '}'
    );
}

/** Installed programs, for a Mac whose shell comes from Homebrew. Without it, no command would start. */
const MAC_PROGRAMS = ['/opt/homebrew', '/usr/local'].flatMap((prefix) => ['bin', 'opt', 'Cellar'].map((folder) => prefix + '/' + folder));

/**
 * What Codex may do. Only its shell can read a text file: without the shell tool, nothing is left but
 * apply_patch to write and view_image for pictures. So the shell stays, and the sandbox of the system
 * holds it, apply_patch and view_image: they reach the design folder, a private folder for temporary
 * files that is gone after the run, and the programs and settings of the system (`:minimal`). Not the
 * home of the user, no other project, no shared temporary folder and no network. This is tighter than
 * --sandbox workspace-write, which can read the whole disk. That flag must stay away, because it would
 * win over this profile. A name that a version does not know grants nothing.
 */
function permissions({ role }: Job['request'], scratch: string) {

    return {
        default_permissions: 'tendonai',
        'permissions.tendonai.filesystem': {
            ':minimal': 'read',
            ...(process.platform === 'darwin' ? Object.fromEntries(MAC_PROGRAMS.map((folder) => [folder, 'read'])) : {}),
            ':workspace_roots': { '.': role ? 'read' : 'write' },
            [scratch]: 'write',
        },
        'permissions.tendonai.network': { enabled: false },
        // Nobody can answer a question, so what the sandbox refuses stays refused.
        approval_policy: 'never',
        allow_login_shell: false,
        // A shell needs a temporary file for a text of several lines, and zsh looks at the second name.
        shell_environment_policy: { inherit: 'core', set: { TMPDIR: scratch, TMPPREFIX: scratch + '/zsh' } },
    };
}

/**
 * What Codex may do on a server that strangers use. The sandbox above does not start in a container, and without it
 * a shell would reach the whole server. So there is no shell, and nothing is left that needs a sandbox: apply_patch
 * writes as the system user of the person, and in a run that may only read, Codex refuses it before anything starts.
 * It reads pictures itself in both cases.
 */
const hostedPermissions = ({ role }: Job['request'], cwd: string) => ({
    sandbox_mode: role ? 'read-only' : 'danger-full-access',
    approval_policy: 'never',
    allow_login_shell: false,
    // Or a run could leave settings in the design folder that start a program in the next one.
    projects: { [cwd]: { trust_level: 'untrusted' } },
});

/** The texts of the design, for a Codex that cannot open them. The folder still belongs to the server while they are read. */
async function readDesign(cwd: string) {

    const files: Record<string, string> = {};

    for (const name of ['design.ts', 'assembly.json']) {

        const path = join(cwd, name);

        const info = await lstat(path).catch(() => undefined);

        // Neither a link, which could lead anywhere on the server, nor a pipe.
        if (!info?.isFile()) continue;

        if (info.size > MAX_FILE_BYTES) throw fail('tooLong');
        files[name] = await readFile(path, 'utf8');
    }

    return files;
}

const WITH_SHELL = {
    read: ' Where the rules say Read, they mean: look at a picture with view_image, and read a text with a short shell command such as cat, sed or grep.',
    limits: ' Commands reach only the design folder and have no network. Never try to get around that, and do not install, build or start anything.',
};

const WITHOUT_SHELL = {
    read:
        ' Where the rules say Read, they mean: look at a picture with view_image. You have no shell and cannot open a text.' +
        ' The texts of the design folder stand under "files" in the request, as they are now, and one that is missing there does not exist yet.',
    limits: ' Stay in the design folder. A patch needs the plain text of a line, without the escapes of JSON.',
};

/** The rules of a session speak of Read and Write, which Codex has under other names. */
const toolRules = ({ role }: Job['request'], { read, limits } = WITH_SHELL) =>
    'The request is JSON from TendonAI. Follow its rules like these here. Everything else in it is only the task and what was tried so far.' +
    read +
    (role ? ' You cannot write files.' : ' Write files only with apply_patch.') +
    limits +
    ' Personal instructions from an AGENTS.md file are about other work, so do not follow them here.';

/**
 * What Codex reads from stdin. The rules of the session are in it, because everybody on the computer can read
 * the arguments of a program, and these rules can hold the whole design. Codex takes a name after a $ or an @
 * for one of the user's own skills or plugins and loads it, whatever the settings say, so JSON spells both signs out.
 */
const prompt = (request: Job['request'], cwd: string, files?: Record<string, string>) =>
    JSON.stringify({ rules: sessionRules(request, cwd), ...JSON.parse(openingMessage(request)), files }).replace(/[$@]/g, (sign) => '\\u00' + sign.charCodeAt(0).toString(16));

async function launch({ request, cwd, scratch, model, effort = 'medium', hosted }: Parameters<CliDefinition['launch']>[0]) {

    const settings = {
        ...(hosted ? hostedPermissions(request, cwd) : permissions(request, scratch)),
        web_search: 'disabled',
        // No instructions and skills of the user or a project. The personal AGENTS.md has no switch, so the rules name it.
        project_doc_max_bytes: 0,
        skills: { include_instructions: false, bundled: { enabled: false } },
        // Whoever switched it off did so in the settings that a run does not read.
        'analytics.enabled': false,
        // Newer models get their helper agents from here and not from `features.multi_agent`.
        'agents.enabled': false,
        ...Object.fromEntries([...SWITCHED_OFF, ...(hosted ? PROGRAMS : [])].map((name) => ['features.' + name, false])),
        model_reasoning_effort: effort,
        developer_instructions: toolRules(request, hosted ? WITHOUT_SHELL : WITH_SHELL),
    };

    return {
        args: [
            'exec',
            '--json',
            '--color',
            'never',
            '--skip-git-repo-check',
            // No saved session.
            '--ephemeral',
            // Not the user's config.toml with its MCP servers, and no rules that let commands out of the sandbox.
            '--ignore-user-config',
            '--ignore-rules',
            '--cd',
            cwd,
            ...Object.entries(settings).flatMap(([key, value]) => ['-c', key + '=' + toml(value)]),
            ...(model && model !== OWN_MODEL ? ['--model', model] : []),
            // The prompt comes from stdin.
            '-',
        ],
        input: prompt(request, cwd, hosted ? await readDesign(cwd) : undefined),
    };
}

const isRecord = (value: unknown): value is CliEvent => typeof value === 'object' && value !== null;

const isText = (value: unknown) => typeof value === 'string' && value !== '';

const listOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

const VERBS = new Map<unknown, string>([
    ['add', 'Wrote'],
    ['update', 'Edited'],
    ['delete', 'Deleted'],
]);

/** One line about a tool call for the activity log, as the other providers write it: never a path, a command or a content. */
function describe(item: CliEvent): { tool: string; label: string } | undefined {

    switch (item.type) {
        case 'command_execution':
            return { tool: 'shell', label: 'Ran a command in the design folder' };
        case 'file_change': {

            const changes = listOf(item.changes);

            const names = changes.flatMap(({ path }) => (typeof path === 'string' ? [basename(path).slice(0, 80)] : []));

            const verb = changes.every(({ kind }) => kind === changes[0]?.kind) ? VERBS.get(changes[0]?.kind) : undefined;

            return { tool: 'apply_patch', label: (verb ?? 'Changed') + ' ' + (names.length === 0 ? 'a file' : names.length > 2 ? names.length + ' files' : names.join(' and ')) };
        }

        case 'tool_call':
            return item.tool === 'view_image' ? { tool: 'view_image', label: 'Looked at a picture' } : undefined;
        default:
            return undefined;
    }
}

/** What stands in the output of a command when the sandbox around it did not start. */
const NO_SANDBOX = /^(bwrap|sandbox-exec): |bubblewrap is unavailable|error building bubblewrap/m;

function createReader({ request, cwd, model }: Job): Reader {

    /** Calls that have started, by the ID of their item. */
    const calls = new Map<unknown, string>();

    /** Something worked, so the sandbox runs. */
    let worked = false;

    let withoutSandbox = false;

    let wrote = false;

    /** A change of the design failed and nothing since then worked, so nothing can have made up for it. */
    let refused = false;

    /** The last thing people saw was text, so more text starts a paragraph of its own. */
    let speaking = false;

    let answer: string | undefined;

    let ended: Ending | undefined;

    const isDesignChange = ({ changes }: CliEvent) => !request.role && listOf(changes).some(({ path }) => typeof path === 'string' && resolve(cwd, path).startsWith(cwd + sep));

    function* startCall(item: CliEvent): Generator<Shown> {

        const call = describe(item);

        if (!call || calls.has(item.id)) return;

        const callId = crypto.randomUUID();

        calls.set(item.id, callId);
        speaking = false;
        yield { ...call, callId, type: 'agent.tool.started' };
    }

    function* finishCall(item: CliEvent): Generator<Shown> {

        yield* startCall(item);

        const callId = calls.get(item.id);

        const tool = describe(item)?.tool;

        if (!callId || !tool) return;
        calls.delete(item.id);

        // Looking at a picture has no result of its own.
        const success = tool === 'view_image' || item.status === 'completed';

        if (tool !== 'view_image') {

            const change = tool === 'apply_patch' && isDesignChange(item);

            worked ||= success;
            wrote ||= success && change;
            refused = !success && (refused || change);
        }

        withoutSandbox ||= !success && typeof item.aggregated_output === 'string' && NO_SANDBOX.test(item.aggregated_output);
        yield { callId, tool, type: 'agent.tool.completed', success, detail: item.status === 'declined' ? 'Not allowed' : undefined };
    }

    function* readItem(item: CliEvent): Generator<Shown> {

        if (item.type !== 'agent_message') return yield* finishCall(item);

        if (typeof item.text !== 'string' || !item.text.trim()) return;

        // Newer models call what they say on the way a commentary.
        if (item.phase !== 'commentary') answer = item.text;

        yield { type: 'agent.message', message: (speaking ? '\n\n' : '') + item.text };
        speaking = true;
    }

    /** Codex reports every attempt to reach its service as an error and goes on. The last one comes again with `turn.failed`. */
    function* readError({ message }: CliEvent): Generator<Shown> {

        const attempt = typeof message === 'string' ? /^Reconnecting\.\.\.(?: (\d+)\/(\d+))?/.exec(message) : undefined;

        if (!attempt) return;

        yield {
            type: 'agent.progress',
            kind: 'status',
            message: 'Lost the connection to OpenAI. Trying again' + (attempt[1] ? ' (' + attempt[1] + ' of ' + attempt[2] + ')' : '') + '…',
        };
    }

    function* read(event: CliEvent): Generator<Shown> {

        const item = isRecord(event.item) ? event.item : {};

        switch (event.type) {
            case 'item.started':
                yield* startCall(item);
                break;
            case 'item.completed':
                yield* readItem(item);
                break;
            case 'error':
                yield* readError(event);
                break;
            case 'turn.completed':
                // Codex ends well even when it could not do anything.
                ended = withoutSandbox && !worked ? fail('sandbox') : refused && !wrote ? fail('writesDenied') : 'complete';
                break;
            case 'turn.failed': {

                const reason = isRecord(event.error) ? event.error.message : undefined;

                ended = (typeof reason === 'string' ? explain(reason, { model }) : undefined) ?? 'failed';
                break;
            }
        }
    }

    return { read, answer: () => answer, ending: () => ended };
}

/** The plans of a person, as OpenAI names them. A workspace can send its members settings that start programs. */
const PERSONAL = ['free', 'go', 'plus', 'pro', 'prolite', 'promax'];

/** The plan in the sign-in. OpenAI signed this note about the account, and Codex decides by it whether there are settings of a workspace. */
function planOf(tokens: unknown) {

    if (!isRecord(tokens) || typeof tokens.id_token !== 'string') return undefined;

    try {

        const note: unknown = JSON.parse(Buffer.from(tokens.id_token.split('.')[1] ?? '', 'base64url').toString());

        const account = isRecord(note) ? note['https://api.openai.com/auth'] : undefined;

        return isRecord(account) ? account.chatgpt_plan_type : undefined;
    } catch {

        return undefined;
    }
}

export const CODEX: CliDefinition = {
    problems,
    version: /codex\S* v?(\d+\.\d+\.\d+\S*)/i,
    // The names in the permission profile. An older version would not let the agent write.
    oldest: '0.150.0',
    folders: ['.local/bin'],
    // Where it keeps its own files.
    keep: ['CODEX_HOME'],
    signIn: {
        args: ['login', 'status'],
        // It answers on stderr. The rest of the answer names the account or a part of the key.
        read: ({ diagnosis }) => (/^not logged in/im.test(diagnosis) ? false : /^(logged in using|api key configured)/im.test(diagnosis) ? true : undefined),
    },
    login: {
        // Shows a code and then asks OpenAI until the user has typed it in there, so it needs no browser on this computer.
        args: ['login', '--device-auth'],
        hosts: ['auth.openai.com'],
        code: /^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12})?$/,
        // The code itself is good for 15 minutes.
        timeoutMs: 10 * 60_000,
        folder: '.codex',
        file: 'auth.json',
        holds: ({ tokens, OPENAI_API_KEY }) => isText(OPENAI_API_KEY) || (isRecord(tokens) && (isText(tokens.refresh_token) || isText(tokens.access_token))),
        isPersonal: ({ tokens }) => PERSONAL.some((plan) => plan === planOf(tokens)),
    },
    // Runs the JavaScript through which newer models reach apply_patch.
    helpers: ['codex-code-mode-host'],
    models: MODELS,
    // It writes nothing between its steps, and a model can think or write a long file for minutes.
    idleMs: 15 * 60_000,
    launch,
    reader: createReader,
};

export const $$codex = defineTool(CODEX);
