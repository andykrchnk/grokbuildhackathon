import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { AgentError } from './index.ts';

// Small stand-ins for the command line tools: shell scripts that repeat what the real ones wrote.

/** Shell code that writes a text to stdout, or to stderr. */
export function say(text: string, stream: 'out' | 'err' = 'out') {

    return "cat <<'END_OF_TEXT'" + (stream === 'err' ? ' >&2' : '') + '\n' + text + '\nEND_OF_TEXT\n';
}

/** Shell code that writes events as JSON lines. */
export function events(...list: object[]) {

    return say(list.map((event) => JSON.stringify(event)).join('\n'));
}

/** Shell code that starts a program in a session of its own, as Codex starts every command, and writes its ID to a file in the home. */
export const AWAY = `perl -MPOSIX -e 'POSIX::setsid(); open F, ">$ENV{HOME}/away"; print F $$; close F; exec "sleep", "60"' > /dev/null 2>&1 &
while [ ! -s "$HOME/away" ]; do sleep 0.02; done
`;

/** Shell code that starts one such program after the other, so that at any moment one is about to leave the group. Every second one waits a little before that. */
export const LEAVING = `perl -MPOSIX -e 'open F, ">>$ENV{HOME}/away"; for (1 .. 1000) { if (!fork) { select undef, undef, undef, 0.02 * ($_ % 2); POSIX::setsid(); syswrite F, "$$\\n"; exec "sleep", "20" } select undef, undef, undef, 0.002 } sleep 20' > /dev/null 2>&1 &
while [ ! -s "$HOME/away" ]; do sleep 0.02; done
`;

/** Shell code for a tool that needs a moment to stop, in which a program that it started leaves the group. */
export const LEAVES_LATE = `perl -MPOSIX -e '$SIG{TERM} = sub { POSIX::setsid(); open F, ">$ENV{HOME}/away"; print F $$; close F; exec "sleep", "20" }; open F, ">$ENV{HOME}/ready"; print F 1; close F; sleep 20' > /dev/null 2>&1 &
trap 'while [ ! -s "$HOME/away" ]; do sleep 0.02; done; exit' TERM
while [ ! -s "$HOME/ready" ]; do sleep 0.02; done
`;

/** A temporary folder that stands for the computer of a user. */
export async function computer() {

    const root = await realpath(await mkdtemp(join(tmpdir(), 'cli-test-')));

    return {
        root,
        async install(path: string, content: string, mode = 0o700) {

            const file = join(root, path);

            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, content, { mode });

            return file;
        },
        [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
    };
}

/** The AgentError a promise ends with. Everything else fails the test. */
export async function failure(promise: Promise<unknown>) {

    const error = await promise.then(
        () => undefined,
        (reason: unknown) => reason,
    );

    if (!(error instanceof AgentError)) throw new Error('Expected an AgentError and got ' + String(error));

    return { code: error.code, message: error.message };
}

export function alive(pid: number) {

    try {

        process.kill(pid, 0);

        return true;
    } catch {

        return false;
    }
}

/** What Claude Code stores when an account with the plan signs in. */
export const claudeSignIn = (plan?: unknown) => ({ claudeAiOauth: { accessToken: 'access', refreshToken: 'refresh', subscriptionType: plan } });

/** What Codex stores then. The plan is in a signed note about the account. */
export function codexSignIn(plan?: unknown) {

    const note = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_plan_type: plan } })).toString('base64url');

    return { OPENAI_API_KEY: null, tokens: { access_token: 'access', refresh_token: 'refresh', id_token: 'e30.' + note + '.signature' } };
}
