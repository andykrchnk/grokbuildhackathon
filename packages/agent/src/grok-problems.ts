import { describeProblems } from './cli-problems.ts';

import type { AgentError } from './agent-error.ts';

const KEYS = 'https://console.x.ai/team/default/api-keys';

const names = {
    name: 'Grok Build',
    service: 'Grok',
    command: 'grok',
    install: 'curl -fsSL https://x.ai/cli/install.sh | bash',
    update: 'update',
    signIn: 'login --device-code',
    docsUrl: 'https://docs.grok.com/build/cli/headless-scripting',
};

const signIn = ({ tool }: { tool: string }) => [tool + ' ' + names.signIn];

const update = ({ tool }: { tool: string }) => [tool + ' ' + names.update];

export const problems = describeProblems(names, {
    failures: {
        wrongPath: {
            code: 'cli_missing',
            title: 'Grok Build is not at this path',
            message: 'The setting GROK_BIN does not lead to a program. Correct the path, or remove the setting so that TendonAI looks for Grok Build itself.',
            steps: () => ['command -v grok'],
        },
        sandbox: {
            code: 'cli_broken',
            title: 'The sandbox does not start',
            message: 'Grok Build could not start its sandbox, so it refused to run. On Linux the sandbox needs bubblewrap.',
            steps: (commands) => (process.platform === 'linux' ? ['sudo apt install -y bubblewrap'] : update(commands)),
            docsUrl: names.docsUrl,
        },
        wrongHome: {
            code: 'cli_broken',
            title: 'The sign-in folder does not work',
            message: 'TendonAI cannot use the folder for the Grok sign-in. Set GROK_LOGIN_HOME to the full path of a folder it can write.',
        },
        signInFailed: {
            code: 'sign_in_failed',
            title: 'The sign-in did not finish',
            message: 'The sign-in to Grok Build did not finish. Start it again.',
            steps: signIn,
        },
        signInOffline: {
            code: 'sign_in_failed',
            title: 'The sign-in did not finish',
            message: 'Grok Build could not reach the sign-in service. Check the internet connection, then start the sign-in again.',
            steps: signIn,
        },
        signInNotFound: {
            code: 'sign_in_failed',
            title: 'The sign-in was not found',
            message: 'Grok Build finished signing in, but TendonAI could not find the sign-in. Start it again, or use a Grok API key.',
            steps: signIn,
        },
        noLink: {
            code: 'sign_in_failed',
            title: 'No sign-in link',
            message: 'Grok Build did not show a sign-in link. Update it, then start the sign-in again.',
            steps: (commands) => [...update(commands), ...signIn(commands)],
        },
        slowSignIn: {
            code: 'timed_out',
            title: 'The sign-in took too long',
            message: 'The sign-in was not finished within %, so its link no longer works. Start it again.',
            steps: signIn,
        },
        keyRefused: {
            code: 'key_refused',
            title: 'The API key does not work',
            message: 'xAI did not accept the API key. Check that it is complete and still active.',
            docsUrl: KEYS,
        },
        disabled: {
            code: 'not_allowed',
            title: 'Your team does not allow this',
            message: 'The administrator of your Grok team turned off headless mode, which TendonAI needs. Ask them to turn it on.',
        },
        hook: {
            code: 'not_allowed',
            title: 'A hook stopped the run',
            message: 'A hook in the settings of Grok Build stopped this run. Change or remove the hook, then try again.',
            steps: ({ tool }) => [tool + ' inspect'],
        },
    },
    signs: [
        [/administrator has disabled/i, 'disabled'],
        [/sandbox (could not|cannot|can't|failed)|could not enforce|bubblewrap|\bbwrap\b/i, 'sandbox'],
    ],
    notice: /new version of grok|permission required:/i,
});

export type FailureName = Parameters<typeof problems.fail>[0];

export const { fail, problem, startFailure, crash } = problems;

/** The failure behind a text of the CLI, when it is a known one. A wrong key looks exactly like no sign-in. */
export function explain(text: string, { apiKey, model }: { apiKey?: string; model?: string } = {}): AgentError | undefined {

    const error = problems.explain(text, { model });

    return apiKey !== undefined && error?.code === 'not_signed_in' ? fail('keyRefused') : error;
}

// The guide says that more may come; an unknown one is not a success.
const STOP_REASONS = new Map<string, FailureName>([
    ['max_tokens', 'cutOff'],
    ['max_turn_requests', 'stepLimit'],
    ['refusal', 'declined'],
    ['cancelled', 'interrupted'],
    ['hook_blocked', 'hook'],
    ['hook_stopped', 'hook'],
]);

/** What the reason means with which the CLI ends an answer. */
export const endingOf = (stopReason: string) => (stopReason === 'end_turn' ? 'complete' : fail(STOP_REASONS.get(stopReason) ?? 'failed'));
