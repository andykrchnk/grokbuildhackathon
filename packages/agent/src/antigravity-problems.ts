import { describeProblems } from './cli-problems.ts';

/** Stands for a run that does not name a model, so Antigravity takes the one the user chose there or the default of their plan. */
export const OWN_MODEL = 'default';

const shared = describeProblems(
    {
        name: 'Antigravity',
        service: 'Google',
        command: 'agy',
        install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        update: 'update',
        // Its first screen asks for the sign-in.
        signIn: '',
        docsUrl: 'https://antigravity.google/docs/install?tab=cli',
    },
    {
        failures: {
            keySetup: {
                code: 'not_signed_in',
                title: 'Antigravity is set up for an API key',
                message:
                    'Your Antigravity uses a Gemini API key, and TendonAI does not pass keys on to it. Choose Google Gemini here and enter the key, or remove modelProvider from the settings of Antigravity and sign in there.',
            },
            verify: {
                code: 'not_signed_in',
                title: 'Google wants to verify your account',
                message: 'Google wants you to verify your account before Antigravity can work. Start Antigravity in a terminal and follow its steps.',
                steps: ({ tool }) => [tool],
            },
            keychain: {
                code: 'cli_broken',
                title: 'The keychain is locked',
                message: 'Antigravity keeps its sign-in in the keychain of this computer and could not open it. Unlock the keychain, then try again.',
            },
            accountBlocked: {
                code: 'not_allowed',
                title: 'Your account may not use Antigravity',
                message: 'Google does not let this account use Antigravity. Open antigravity.google to see why, or ask your administrator.',
            },
            writesDenied: {
                code: 'not_allowed',
                title: 'Antigravity may not write the design',
                message: 'Antigravity was not allowed to write the design files. A rule on this computer forbids it, usually one of your organization. Ask your administrator.',
            },
            strayed: {
                code: 'provider_failed',
                title: 'The run ended early',
                message: 'Antigravity tried to do something that is not allowed in a design run and ended without an answer. Try again.',
            },
        },
        // What version 1.5.1 really wrote against a stand-in for the service, and texts from its program file and release notes.
        signs: [
            [/flags? provided but not defined|--settings: |unknown agent/i, 'outdated'],
            [/GEMINI_API_KEY environment variable is not set/i, 'keySetup'],
            [/verify your account/i, 'verify'],
            [/keyring is locked/i, 'keychain'],
            [/not eligible/i, 'accountBlocked'],
            [/invalid model selection|\bmodels\/\S+ is not found/i, 'model'],
            [/token count [^\n]*exceeds/i, 'tooLong'],
            [/output token limit/i, 'cutOff'],
            [/safety filter/i, 'declined'],
            [/credits? balance|prepaid (balance|wallet)|out of credits/i, 'noCredit'],
            // The words for too many requests in a minute also say "check quota".
            [/resource has been exhausted/i, 'rateLimit'],
            [/quota|usage limit/i, 'usageLimit'],
            [/overloaded|capacity|high traffic|\bUNAVAILABLE\b|error 5\d\d\b/i, 'service'],
            [/invalid authentication credentials|\bUNAUTHENTICATED\b/i, 'expired'],
            [/\bPERMISSION_DENIED\b/i, 'accountBlocked'],
            [/\bRESOURCE_EXHAUSTED\b/i, 'rateLimit'],
            [/no such host|dial tcp|inference connection failed/i, 'offline'],
        ],
    },
);

export const problems: typeof shared = {
    ...shared,
    explain: (text, { model } = {}) => shared.explain(text, { model: model === OWN_MODEL ? undefined : model }),
};
