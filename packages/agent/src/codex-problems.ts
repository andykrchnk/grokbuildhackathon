import { describeProblems, withStatus } from './cli-problems.ts';

/** Stands for a run that does not name a model, so Codex takes its own default. */
export const OWN_MODEL = 'default';

const shared = describeProblems(
    {
        name: 'Codex',
        service: 'OpenAI',
        command: 'codex',
        // Also updates it. An old Codex does not know `codex update` and would take the word for a prompt.
        install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
        signIn: 'login',
        docsUrl: 'https://learn.chatgpt.com/docs/codex/cli',
    },
    {
        failures: {
            signedOut: {
                code: 'not_signed_in',
                title: 'Sign in to Codex',
                message: 'Codex is installed but not signed in. Sign in once, then the design agent can work. On a computer without a browser, add --device-auth to the command.',
                steps: ({ tool }) => [tool + ' login'],
            },
            // A run leaves out the user's settings, and one of them can say that the sign-in is somewhere else.
            signInMissing: {
                code: 'not_signed_in',
                title: 'Codex did not find its sign-in',
                message:
                    'Codex did not find its sign-in for this run. Sign in again. If your Codex settings keep the sign-in in the system keychain, the design agent cannot use it: set cli_auth_credentials_store to file first.',
                steps: ({ tool }) => [tool + ' login'],
            },
            deviceLoginOff: {
                code: 'sign_in_failed',
                title: 'Signing in with a code is switched off',
                message:
                    'OpenAI does not let this account sign in to Codex with a code yet. Switch on device code login in the security settings of ChatGPT. Then start the sign-in again.',
            },
            // The page of OpenAI refuses a code when the account does not allow them, and Codex goes on waiting.
            slowSignIn: {
                code: 'timed_out',
                title: 'The sign-in took too long',
                message:
                    'The sign-in was not finished within %, so its code no longer works. Start it again. If OpenAI did not take the code, first switch on device code login in the security settings of ChatGPT.',
            },
            usageLimit: {
                code: 'no_credit',
                title: 'Your Codex limit is reached',
                message: 'The Codex limit of your ChatGPT plan is reached. Wait until it resets or choose a larger plan, then continue.',
            },
            limitUntil: {
                code: 'no_credit',
                title: 'Your Codex limit is reached',
                message: 'The Codex limit of your ChatGPT plan is reached. Next reset: %. Wait until then or choose a larger plan, then continue.',
            },
            spendLimit: {
                code: 'no_credit',
                title: 'Your spend limit is reached',
                message: 'The spend limit of your OpenAI account or workspace is reached. Raise it, or ask the owner of the workspace to do so, then continue.',
            },
            planWithoutCodex: {
                code: 'no_credit',
                title: 'Your plan does not include Codex',
                message: 'Your ChatGPT plan does not include Codex. Choose a larger plan, then continue.',
            },
            accountBlocked: {
                code: 'not_allowed',
                title: 'Your account may not use Codex',
                message: 'OpenAI does not let this account use Codex here. Open chatgpt.com to see why, or ask the administrator of your workspace.',
            },
            managed: {
                code: 'not_allowed',
                title: 'A rule stops Codex',
                message: 'A rule on this computer, usually one of your organization, does not let Codex work for the design agent. Ask your administrator.',
            },
            writesDenied: {
                code: 'not_allowed',
                title: 'Codex may not write the design',
                message: 'Codex was not able to write the design files. Usually a rule on this computer forbids it. Ask your administrator.',
            },
            sandbox: {
                code: 'cli_broken',
                title: 'The sandbox of Codex does not start',
                message:
                    'Codex works in a sandbox that keeps it in the design folder, and this computer did not let the sandbox start. On Linux it needs bubblewrap and user namespaces, which most containers do not allow.',
            },
            settings: {
                code: 'cli_broken',
                title: 'Codex cannot read its settings',
                message: 'Codex cannot read its own settings. Correct its file config.toml, then try again.',
            },
        },
        // The texts in the source of version 0.180.0. The apostrophe in "You’ve" is a typographic one, so no sign relies on it.
        signs: [
            [/unknown configuration field|error parsing -c|requires a newer version of codex/i, 'outdated'],
            [/device code login is not enabled/i, 'deviceLoginOff'],
            [/requirements\.toml|requirements do not allow/i, 'managed'],
            [/error loading configuration/i, 'settings'],
            // A setting that this version does not understand, because a run reads none of the user's.
            [/error loading config\.toml/i, 'outdated'],
            [/bubblewrap|\bbwrap: |codex-linux-sandbox|sandbox_apply/i, 'sandbox'],
            [/not logged in\. run/i, 'signInMissing'],
            [withStatus('401', /could not be refreshed/), 'expired'],
            [/to use codex with your/i, 'planWithoutCodex'],
            // Only a plain time or date is repeated: 3:45 PM or Dec 1st, 2026 3:45 PM.
            [/usage limit[^\n]* try again at ((?:[A-Z][a-z]{2} \d{1,2}[a-z]{2}, \d{4} )?\d{1,2}:\d{2} [AP]M)\./i, 'limitUntil'],
            [/usage limit/i, 'usageLimit'],
            [/spend (cap|limit)/i, 'spendLimit'],
            [/out of credits|quota exceeded|insufficient_quota/i, 'noCredit'],
            [withStatus('403', /unsupported_country|(country|region)[^\n]{0,40} not supported/), 'accountBlocked'],
            [/content_filter|flagged|(usage|content|safety) polic/i, 'declined'],
            [/max_output_tokens/i, 'cutOff'],
            [/ran out of room/i, 'tooLong'],
            [/rate.?limit/i, 'rateLimit'],
            [/idle timeout/i, 'silent'],
            [/high demand|\bcapacity\b/i, 'service'],
            [/stream disconnected|connection failed/i, 'offline'],
        ],
        // Its log lines. They also report trouble that it got over.
        notice: /^\d{4}-\d\d-\d\dT\S+ +[A-Z]+ /,
    },
);

export const problems: typeof shared = {
    ...shared,
    explain: (text, { model } = {}) => shared.explain(text, { model: model === OWN_MODEL ? undefined : model }),
    // Versions before 0.180.0 do not handle SIGTERM, so somebody stopped it. Later ones end the run themselves and leave.
    crash: (exit) => (exit.signal === 'SIGTERM' ? shared.fail('interrupted') : shared.crash(exit)),
};
