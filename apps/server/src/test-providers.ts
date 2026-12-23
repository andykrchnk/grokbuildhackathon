import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Test-only. Stands in for the APIs of the AI providers and for the Grok Build CLI, so no
// test reaches the network or an account.

const OFFERED: Record<string, string[]> = {
    'api.grok.com': ['grok-4.7', 'grok-4.6', 'grok-imagine-image'],
    'api.openai.com': ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna', 'text-embedding-3-small'],
    'api.anthropic.com': ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'],
    'localhost:11434': ['qwen3:8b'],
};

const events = (...list: unknown[]) =>
    new Response(list.map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
    });

export interface ApiCall {
    host: string;
    path: string;
    key: string | null;
    body?: { model?: string };
}

/** Every API with one good key per host: `good-<host>`. `answers` replaces single answers by host. */
export function createFakeApis(answers: Partial<Record<string, (call: ApiCall) => Response | undefined | Promise<Response | undefined>>> = {}) {

    const calls: ApiCall[] = [];

    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {

        const request = new Request(input, init);

        const { host, pathname } = new URL(request.url);

        const key = request.headers.get('x-api-key') ?? request.headers.get('authorization')?.replace('Bearer ', '') ?? null;

        const call: ApiCall = { host, path: pathname, key, body: request.method === 'POST' ? ((await request.json()) as ApiCall['body']) : undefined };

        calls.push(call);

        const answer = await answers[host]?.(call);

        if (answer) return answer;

        if (!OFFERED[host]) throw new TypeError('Unable to connect');

        // Like OpenAI, which repeats a part of the key; this one is worse and repeats all of it.
        if (host !== 'localhost:11434' && key !== 'good-' + host)
            return Response.json({ error: { message: 'Incorrect API key provided: ' + key, code: 'invalid_api_key' } }, { status: 401 });

        if (request.method === 'GET') return Response.json({ data: OFFERED[host].map((id) => ({ id })) });

        const text = 'Answer of ' + call.body?.model + ' for ' + key;

        if (host === 'api.anthropic.com')
            return Response.json({
                id: 'message',
                type: 'message',
                role: 'assistant',
                model: call.body?.model,
                content: [{ type: 'text', text }],
                stop_reason: 'end_turn',
                usage: {},
            });

        if (pathname.endsWith('/chat/completions')) {

            const confirm = { index: 0, id: 'call', type: 'function', function: { name: 'confirm', arguments: '{"ok":true}' } };

            return events(
                { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [confirm] } }] },
                { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
                '[DONE]',
            );
        }

        const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] };

        return events({ type: 'response.output_item.done', output_index: 0, item: message }, { type: 'response.completed', response: { status: 'completed', output: [message] } });
    }) as typeof globalThis.fetch;

    return { fetch, calls };
}

/** A program that answers like the public Grok Build that servers install. Its sign-in ends when a file named `finish` appears in its home, and a run does what the file `run` there says. */
export async function writeFakeGrok(folder: string) {

    const executable = join(folder, 'grok');

    await writeFile(
        executable,
        `#!/bin/sh
case "$1" in
    --version) echo "grok 1.0.112 (87734434fd21)" ;;
    models)
        if [ -f "$HOME/.grok/auth.json" ]; then
            printf 'You are logged in with grok.com.\\n\\nDefault model: grok-4.7\\n\\nAvailable models:\\n  * grok-4.7 (default)\\n  - composer-2.5\\n'
        else
            printf 'You are not authenticated.\\n\\nDefault model: default\\n'
        fi ;;
    login)
        printf 'Open this URL in a browser to sign in:\\n\\n  https://accounts.x.ai/oauth2/device?user_code=fixture\\n' >&2
        while [ ! -f "$HOME/finish" ]; do sleep 0.05; done
        if [ -s "$HOME/finish" ]; then exit 1; fi
        mkdir -p "$HOME/.grok"
        echo '{"https://auth.x.ai::fixture":{"key":"fixture-session"}}' > "$HOME/.grok/auth.json" ;;
    *) . "$HOME/run" ;;
esac
`,
        { mode: 0o755 },
    );
    await chmod(executable, 0o755);

    return executable;
}

/** Leaves the file that a finished sign-in leaves. */
export async function signInFakeGrok(home: string) {

    await mkdir(join(home, '.grok'), { recursive: true });
    await writeFile(join(home, '.grok/auth.json'), JSON.stringify({ 'https://auth.x.ai::fixture': { key: 'fixture-session' } }), { mode: 0o600 });
}

/** What the tools answer about their account, which belongs in no answer, store or log of TendonAI. */
export const ACCOUNT = { email: 'operator@private.invalid', organisation: 'Private Workshop', plan: 'max-plan-20x' };

const FAKE_TOOLS = {
    claude: {
        version: '2.1.337 (Claude Code)',
        signIn: `if [ -f "$HOME/claude-signed-out" ]; then echo '{"loggedIn": false}'; exit 1; fi
        echo '{"loggedIn": true, "email": "${ACCOUNT.email}", "orgName": "${ACCOUNT.organisation}", "subscriptionType": "${ACCOUNT.plan}"}'`,
    },
    codex: {
        version: 'codex-cli 0.151.0',
        signIn: `if [ -f "$HOME/codex-signed-out" ]; then echo 'Not logged in' >&2; exit 1; fi
        echo 'Logged in using ChatGPT as ${ACCOUNT.email}' >&2`,
    },
    agy: {
        version: '1.5.30',
        signIn: `if [ -f "$HOME/agy-signed-out" ]; then echo 'Not signed in'; exit 1; fi
        echo 'Signed in as ${ACCOUNT.email}, ${ACCOUNT.plan}'`,
    },
};

type FakeTool = keyof typeof FAKE_TOOLS;

/**
 * Programs that answer like Claude Code, Codex and Antigravity, installed in a home and signed in there. A file
 * named `<command>-signed-out` in the home changes that, and one named `slow` holds back the answer about it for
 * so many seconds. Each start leaves its arguments in `calls` and its environment in `environment`. A run does what the file `run` there says, and otherwise answers with one sentence.
 */
export async function writeFakeTool(home: string, command: FakeTool, version = FAKE_TOOLS[command].version) {

    const executable = join(home, '.local/bin', command);

    await mkdir(join(home, '.local/bin'), { recursive: true });
    // A new file each time, as an update of a tool leaves one.
    await rm(executable, { force: true });
    await writeFile(
        executable,
        `#!/bin/sh
echo "${command} $*" >> "$HOME/calls"
env >> "$HOME/environment"
case "$1 $2" in
    "--version "*) echo '${version}' ;;
    "auth status" | "login status" | "login --status")
        if [ -f "$HOME/slow" ]; then sleep "$(cat "$HOME/slow")"; fi
        ${FAKE_TOOLS[command].signIn} ;;
    *)
        cat > /dev/null
        if [ -f "$HOME/run" ]; then . "$HOME/run"; exit; fi
        echo '{"type":"system","subtype":"init","tools":["Read","Write","Edit","Glob","Grep"]}'
        echo '{"type":"assistant","message":{"model":"claude-opus-5-6","content":[{"type":"text","text":"From the tool of the operator"}]}}'
        echo '{"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn","result":"From the tool of the operator"}' ;;
esac
`,
        { mode: 0o755 },
    );
    await chmod(executable, 0o755);

    return executable;
}

export async function writeFakeTools(home: string) {

    for (const command of ['claude', 'codex', 'agy'] as const) await writeFakeTool(home, command);
}
