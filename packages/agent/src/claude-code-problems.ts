import { describeProblems } from './cli-problems.ts';

const shared = describeProblems(
    {
        name: 'Claude Code',
        service: 'Claude',
        command: 'claude',
        install: 'curl -fsSL https://claude.ai/install.sh | bash',
        update: 'update',
        signIn: 'auth login',
        docsUrl: 'https://code.claude.com/docs/en/setup',
    },
    {
        failures: {
            codeRefused: {
                code: 'sign_in_failed',
                title: 'The code did not work',
                message: 'Claude did not accept this code. It may be incomplete, too old or from an earlier sign-in. Start the sign-in again to get a new one.',
                steps: ({ tool }) => [tool + ' auth login'],
            },
            limitUntil: {
                code: 'no_credit',
                title: 'Your Claude limit is reached',
                message: 'The usage limit of your Claude plan is reached. Next reset: %. Wait until then or choose a larger plan, then continue.',
            },
            spendLimit: {
                code: 'no_credit',
                title: 'Your spend limit is reached',
                message: 'The spend limit of your Claude account is reached. Raise it in the settings of your account or wait until it resets, then continue.',
            },
            accountBlocked: {
                code: 'not_allowed',
                title: 'Your account may not use Claude Code',
                message: 'Your Claude account or organization does not allow the use of Claude Code. Open claude.ai to see why, or ask your administrator.',
            },
            writesDenied: {
                code: 'not_allowed',
                title: 'Claude Code may not write the design',
                message: 'Claude Code was not allowed to write the design files. A rule on this computer forbids it, usually one of your organization. Ask your administrator.',
            },
            signInBusy: {
                code: 'provider_failed',
                title: 'The sign-in was busy',
                message: 'Another Claude Code renewed the sign-in at the same moment. Try again in a minute.',
            },
        },
        // The texts of https://code.claude.com/docs/en/errors and the ones version 2.1.337 really wrote.
        signs: [
            [/unknown (option|command)|or (newer|later) is required/i, 'outdated'],
            [/that code wasn.t accepted/i, 'codeRefused'],
            [/another Claude Code process is refreshing/i, 'signInBusy'],
            [
                /organization has (been )?disabled|disabled organization|account is on hold|administrator policy|usage is paused for your organization|can.t use your claude subscription|organization requires an api key/i,
                'accountBlocked',
            ],
            [/selected model|is not available with the|restricted by your organization/i, 'model'],
            [/not logged in/i, 'signedOut'],
            [/\/login\b|failed to (authenticate|refresh)|invalid api key|login (expired|reached)/i, 'expired'],
            [/spend(ing)? (limit|cap)|\bbudget\b/i, 'spendLimit'],
            // Only a plain time or date is repeated: 3:45pm, Mon 12:00am or Dec 1.
            [/hit your [^\n]{0,40}\blimit · resets ((?:[A-Z][a-z]{2} )?(?:\d{1,2}(?::\d{2})?[ap]m|\d{1,2}))\b/i, 'limitUntil'],
            [/hit your [^\n]{0,40}\blimit/i, 'usageLimit'],
            [/temporarily limiting requests/i, 'service'],
            [/output token maximum/i, 'cutOff'],
            [/context (limit|exceeds)/i, 'tooLong'],
            [/safeguards|usage policy|content filtering|can't help with this/i, 'declined'],
            [/unable to connect|can't reach|couldn't connect|no internet|connection (lost|dropped)|ssl certificate|went to sleep/i, 'offline'],
            [/no response from api|stopped arriving|never arrived/i, 'silent'],
        ],
    },
);

export const problems: typeof shared = {
    ...shared,
    // It handles SIGTERM itself and leaves with this code, so somebody stopped it.
    crash: (exit) => (exit.code === 143 ? shared.fail('interrupted') : shared.crash(exit)),
};

export type FailureName = Parameters<typeof problems.fail>[0];
