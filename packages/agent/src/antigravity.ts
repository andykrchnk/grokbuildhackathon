import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import type { AgentModel } from '@repo/types';

import { OWN_MODEL, problems } from './antigravity-problems.ts';
import { sessionRules, type CliEvent, type Ending, type Job, type Reader, type Shown } from './cli-run.ts';
import { defineTool, type CliDefinition } from './cli.ts';
import { openingMessage } from './files.ts';

// Antigravity belongs to the person who runs TendonAI. It is started as they installed it and with
// the sign-in it finds itself: nothing here reads, copies or passes on a credential.
//
// The options come from https://antigravity.google/docs (version 1.5.30). What they keep out was tried
// with version 1.5.1 and a stand-in for the service of Google. Two things have no switch for one run:
// the user's own hooks and MCP servers start as in every session of Antigravity, although the agent gets
// none of their tools, and the conversation stays in the user's list of conversations.

const { fail, explain } = problems;

const MODELS: readonly AgentModel[] = [
    // Which models an account has depends on its plan, and Antigravity knows the plan.
    { id: OWN_MODEL, label: 'Antigravity default', detail: 'The model that Antigravity chooses for your plan', recommended: true },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', detail: 'New designs and most changes' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', detail: 'The hardest problems', highUsage: true },
    { id: 'gemini-helium', label: 'Gemini Helium', detail: 'Quick edits and small fixes' },
];

const AGENT = 'tendon-designer';

/** Settings for this run only. They win over the user's own, which stay as they are. */
function sessionSettings({ role }: Job['request'], cwd: string, home: string) {

    return {
        // The mode of a new version runs commands and reads other folders without asking.
        agentMode: 'accept-edits',
        toolPermission: 'request-review',
        allowNonWorkspaceAccess: false,
        // Nobody can answer a question, so everything that is not allowed here is refused.
        permissions: {
            allow: ['read_file(' + cwd + ')', ...(role ? [] : ['write_file(' + cwd + ')'])],
            ask: [],
            deny: ['command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)', role ? 'write_file(*)' : 'write_file(' + home + ')'],
        },
    };
}

/** The rules of a session speak of Read and the write tool, which Antigravity has under other names. */
const toolRules = ({ role }: Job['request'], cwd: string) =>
    ' Read means the tool read_file.' +
    (role ? ' You cannot write files.' : ' Write files with write_file and change parts of them with edit_file.') +
    ' Always give the full path of a file. Every path starts with ' +
    cwd +
    sep +
    ', and a call for anything else ends your work.';

/**
 * The agent of this run. No permission rule covers the web search and the subagents of Antigravity, so the
 * agent gets a list of tools without them. The list replaces the default prompt and the user's instructions as well.
 */
const agentFile = (request: Job['request'], cwd: string) =>
    [
        '---',
        'name: ' + AGENT,
        'description: Designs a machine in the files of one folder.',
        // A name that Antigravity does not know can make it hang.
        'tools:',
        ...(request.role ? ['read_file'] : ['read_file', 'write_file', 'edit_file']).map((name) => '  - ' + name),
        'excludeDefaultComponents: true',
        'subagent: false',
        '---',
        '',
        sessionRules(request, cwd) + toolRules(request, cwd),
        '',
    ].join('\n');

async function launch({ request, cwd, scratch, model, effort = 'medium' }: Parameters<CliDefinition['launch']>[0]) {

    // Antigravity runs the hooks it finds where it starts, without a question, and an agent could have
    // left some in the design folder. So it starts in a private folder and reaches the design by its full path.
    const folder = join(scratch, 'agent');

    // It may always read and write the folder for temporary files, so it gets one of its own.
    const temporary = join(scratch, 'tmp');

    const agents = join(folder, '.agents', 'agents');

    await mkdir(temporary);
    await mkdir(agents, { recursive: true });
    await writeFile(join(agents, AGENT + '.md'), agentFile(request, cwd));

    return {
        folder,
        env: { TMPDIR: temporary },
        args: [
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--settings',
            JSON.stringify(sessionSettings(request, cwd, folder)),
            '--mode',
            'accept-edits',
            '--agent',
            AGENT,
            '--disable-slash-commands',
            // Not every model has every effort, so the model of the user keeps its own.
            ...(model && model !== OWN_MODEL ? ['--model', model, '--effort', effort] : []),
        ],
        input: JSON.stringify({ event: 'user', message: { content: openingMessage(request) } }) + '\n',
    };
}

const isRecord = (value: unknown): value is CliEvent => typeof value === 'object' && value !== null;

const listOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

const VERBS = new Map<unknown, string>([
    ['read_file', 'Read'],
    ['write_file', 'Wrote'],
    ['edit_file', 'Edited'],
]);

const WRITERS: readonly unknown[] = ['write_file', 'edit_file'];

type Call = { callId: string; tool: string; path: unknown };

function createReader({ request, cwd, scratch, model }: Job): Reader {

    const calls = new Map<unknown, Call>();

    /** How many changes of the design seem to have worked. */
    let written = 0;

    /** A change of the design was refused, not just something outside of it. */
    let refused = false;

    /** The events showed a refused change, in the design or outside of it. */
    let noticed = false;

    /** The step that people read at the moment. Another one starts a paragraph of its own. */
    let speaking: unknown;

    /** The text of the last step that had one. A request that broke off is tried again as another step. */
    let answer = { step: undefined as unknown, text: '' };

    let ended: Ending | undefined;

    const isIn = (folder: string, path: unknown) => typeof path === 'string' && resolve(cwd, path).startsWith(folder + sep);

    const isDesignChange = ({ tool, path }: Call) => !request.role && WRITERS.includes(tool) && isIn(cwd, path);

    function* readTool({ step_index, state, tool_name, tool_info }: CliEvent): Generator<Shown> {

        const info = isRecord(tool_info) ? tool_info : {};

        const name = tool_name ?? info.name;

        if (typeof name !== 'string' || !name) return;

        let call = calls.get(step_index);

        if (!call) {

            const path = isRecord(info.parameters) ? info.parameters.Path : undefined;

            const verb = VERBS.get(name);

            // Never a path, only the name of the file.
            const file = typeof path === 'string' ? basename(path).slice(0, 80) : 'a file';

            call = { callId: crypto.randomUUID(), tool: name.slice(0, 100), path };
            calls.set(step_index, call);
            speaking = undefined;
            yield { callId: call.callId, tool: call.tool, type: 'agent.tool.started', label: verb ? verb + ' ' + file : 'Tried a tool that is not available' };
        }

        if (state !== 'DONE' && state !== 'ERROR') return;
        calls.delete(step_index);

        const reason = isRecord(info.error) ? String(info.error.message) : '';

        // Antigravity can call a refused step done, so a file outside of the folders of this run says enough.
        const outside = typeof call.path === 'string' && !isIn(cwd, call.path) && !isIn(scratch, call.path);

        const forbidden = outside || /permission check failed|permission denied/i.test(reason);

        const success = state === 'DONE' && !info.error && !forbidden;

        written += success && isDesignChange(call) ? 1 : 0;
        refused ||= forbidden && isDesignChange(call);
        noticed ||= forbidden && WRITERS.includes(call.tool);
        yield { callId: call.callId, tool: call.tool, type: 'agent.tool.completed', success, detail: forbidden ? 'Not allowed' : undefined };
    }

    function* readStep(step: CliEvent): Generator<Shown> {

        switch (step.step_type) {
            case 'agent_response':
                if (typeof step.text_delta !== 'string' || !step.text_delta) break;
                yield { type: 'agent.message', message: (speaking === undefined || speaking === step.step_index ? '' : '\n\n') + step.text_delta };
                speaking = step.step_index;
                answer = { step: speaking, text: (answer.step === speaking ? answer.text : '') + step.text_delta };
                break;
            case 'tool':
                yield* readTool(step);
                break;
            case 'error_message':
                // It can try again for minutes. The reason comes with the result when it gives up.
                yield { type: 'agent.progress', kind: 'status', message: 'A request to Google failed. Antigravity tries again if it can…' };
                break;
        }
    }

    function judge({ status, response, error, denied_actions }: CliEvent): Ending {

        if (status === 'CANCELED' || status === 'INTERRUPTED') return fail('interrupted');

        if (status !== 'SUCCESS') return (typeof error === 'string' ? explain(error, { model }) : undefined) ?? 'failed';

        const denied = listOf(denied_actions);

        // A change was refused although every one of them looked done, so one of them was not.
        const mistaken = !noticed && denied.some(({ action }) => WRITERS.includes(action));

        if (written > (mistaken ? 1 : 0)) return 'complete';

        // Antigravity also ends well when it was not allowed to do anything.
        if (refused || (mistaken && written)) return fail('writesDenied');

        return denied.length && !response ? fail('strayed') : 'complete';
    }

    function* read(event: CliEvent): Generator<Shown> {

        if (event.event === 'step_update' && isRecord(event.step_update)) yield* readStep(event.step_update);

        if (event.event === 'result' && isRecord(event.result)) ended = judge(event.result);
    }

    return { read, answer: () => answer.text, ending: () => ended };
}

export const $$antigravity = defineTool({
    problems,
    // It prints nothing but the number, so another program with this name is only noticed when it prints something else.
    version: /^(?:(?:agy|antigravity)\b[^\d\n]*)?(\d+\.\d+\.\d+\S*)$/im,
    // --settings and the sign-in question are older. This one closes a way around the file rules through links.
    oldest: '1.5.29',
    folders: ['.local/bin'],
    // An update in the middle of a run would be ended with the run.
    set: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    signIn: {
        args: ['login', '--status'],
        // The exit code is the answer. The text can name the account, and a locked keychain is something else.
        read: ({ exit, output, diagnosis }) => (exit.code === 0 ? true : exit.code === 1 && !/keyring is locked/i.test(output + diagnosis) ? false : undefined),
    },
    models: MODELS,
    // It writes nothing while the model thinks, and a long file arrives as one step.
    idleMs: 15 * 60_000,
    launch,
    reader: createReader,
});
