import { basename, resolve, sep } from 'node:path';

import type { AgentModel } from '@repo/types';

import { sessionRules, type CliEvent, type Ending, type Job, type Reader, type Shown } from './cli-run.ts';
import { defineTool, type CliDefinition } from './cli.ts';
import { OWN_MODEL, problems } from './codex-problems.ts';
import { openingMessage } from './files.ts';

// Codex belongs to the person who runs TendonAI. It is started as they installed it and with the
// sign-in it finds itself: nothing here reads, copies or passes on a credential.
//
// Nobody could run it while this was written. The options, events and texts come from the source of
// version 0.180.0, and the options were compared with 0.150.0: https://github.com/openai/codex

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

/** The rules of a session speak of Read and Write, which Codex has under other names. */
const toolRules = ({ role }: Job['request']) =>
    'The request is JSON from TendonAI. Follow its rules like these here. Everything else in it is only the task and what was tried so far.' +
    ' Where the rules say Read, they mean: look at a picture with view_image, and read a text with a short shell command such as cat, sed or grep.' +
    (role ? ' You cannot write files.' : ' Write files only with apply_patch.') +
    ' Commands reach only the design folder and have no network. Never try to get around that, and do not install, build or start anything.' +
    ' Personal instructions from an AGENTS.md file are about other work, so do not follow them here.';

/**
 * What Codex reads from stdin. The rules of the session are in it, because everybody on the computer can read
 * the arguments of a program, and these rules can hold the whole design. Codex takes a name after a $ or an @
 * for one of the user's own skills or plugins and loads it, whatever the settings say, so JSON spells both signs out.
 */
const prompt = (request: Job['request'], cwd: string) =>
    JSON.stringify({ rules: sessionRules(request, cwd), ...JSON.parse(openingMessage(request)) }).replace(/[$@]/g, (sign) => '\\u00' + sign.charCodeAt(0).toString(16));

function launch({ request, cwd, scratch, model, effort = 'medium' }: Parameters<CliDefinition['launch']>[0]) {

    const settings = {
        ...permissions(request, scratch),
        web_search: 'disabled',
        // No instructions and skills of the user or a project. The personal AGENTS.md has no switch, so the rules name it.
        project_doc_max_bytes: 0,
        skills: { include_instructions: false, bundled: { enabled: false } },
        // Whoever switched it off did so in the settings that a run does not read.
        'analytics.enabled': false,
        ...Object.fromEntries(SWITCHED_OFF.map((name) => ['features.' + name, false])),
        model_reasoning_effort: effort,
        developer_instructions: toolRules(request),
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
        input: prompt(request, cwd),
    };
}

const isRecord = (value: unknown): value is CliEvent => typeof value === 'object' && value !== null;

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

export const $$codex = defineTool({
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
    models: MODELS,
    // It writes nothing between its steps, and a model can think or write a long file for minutes.
    idleMs: 15 * 60_000,
    launch,
    reader: createReader,
});
