import { homedir } from 'node:os';

import { ModelIdZod, type AgentProblem, type AgentProblemCode } from '@repo/types';

import { AgentError } from './agent-error.ts';

import type { Exit } from './cli-process.ts';

// Everything that can go wrong with a command line tool, in words for the user. The texts are
// the same for every tool. A tool adds the failures and the signs that only it has.

/** The names and commands that the texts need. */
export type CliNames = {
    /** What people call the tool, such as Grok Build. */
    name: string;
    /** The AI and the account behind it, such as Grok. */
    service: string;
    /** What people type to start it. */
    command: string;
    /** Installs it, as a whole terminal command. */
    install: string;
    /** What follows the command to update the tool. Without it, installing it again does. */
    update?: string;
    /** What follows the command to sign in; empty when starting the tool is enough. */
    signIn: string;
    docsUrl: string;
};

/** How to call the tool in a terminal, and how to call it for the home that holds the sign-in. */
type Commands = { file: string; tool: string };

export type Failure = {
    code: AgentProblemCode;
    title: string;
    /** For the user. `%` stands for a detail, such as the name of a model. */
    message: string;
    steps?: (commands: Commands) => string[];
    docsUrl?: string;
};

/** The first entry of a code is its default. */
function commonFailures({ name, service, command, install, update, signIn }: CliNames) {

    const installSteps = () => [install];

    const updateSteps = ({ tool }: Commands) => [update === undefined ? install : tool + ' ' + update];

    const signInSteps = ({ tool }: Commands) => [(tool + ' ' + signIn).trim()];

    return {
        missing: {
            code: 'cli_missing',
            title: name + ' is not installed',
            message: 'TendonAI did not find the ' + name + ' CLI on the computer it runs on. Install it, then check again.',
            steps: installSteps,
        },
        otherProgram: {
            code: 'cli_missing',
            title: 'This is another program',
            message: 'The program named ' + command + ' on this computer is not ' + name + '. Install ' + name + ', then check again.',
            steps: installSteps,
        },
        broken: {
            code: 'cli_broken',
            title: name + ' does not start',
            message: name + ' is installed but does not start. Install it again.',
            steps: installSteps,
        },
        notExecutable: {
            code: 'cli_broken',
            title: name + ' may not start',
            message: name + ' is installed, but its file is not allowed to run.',
            steps: ({ file }) => ['chmod +x ' + file],
        },
        wrongProcessor: {
            code: 'cli_broken',
            title: 'Wrong version of ' + name,
            message: 'This copy of ' + name + ' is made for another type of processor. Install it again to get the right one.',
            steps: installSteps,
        },
        stoppedAtStart: {
            code: 'cli_broken',
            title: 'macOS stopped ' + name,
            message: 'macOS stopped ' + name + ' as soon as it started, because it does not trust this copy. Install it again with the official installer.',
            steps: installSteps,
        },
        outOfMemory: {
            code: 'cli_broken',
            title: 'The system stopped ' + name,
            message: 'The system stopped ' + name + ', usually because the memory was full. Close other programs, then try again.',
        },
        diskFull: {
            code: 'cli_broken',
            title: 'The disk is full',
            message: name + ' could not save its files because the disk is full. Free up some space, then try again.',
        },
        userSwitch: {
            code: 'cli_broken',
            title: name + ' does not start',
            message: 'This server could not switch to the restricted user that runs ' + name + '. It needs setpriv from util-linux.',
            steps: () => ['sudo apt install -y util-linux'],
        },
        wrongHome: {
            code: 'cli_broken',
            title: 'The sign-in folder does not work',
            message: 'TendonAI cannot use the home folder that holds the sign-in to ' + name + '. Its full path is needed.',
        },
        outdated: {
            code: 'cli_outdated',
            title: name + ' is too old',
            message: 'This version of ' + name + ' does not know an option that TendonAI needs. Update it, then try again.',
            steps: updateSteps,
        },
        unreadable: {
            code: 'cli_outdated',
            title: name + ' answered in an unknown way',
            message: 'TendonAI could not read the answer of this version of ' + name + '. Update it, then try again.',
            steps: updateSteps,
        },
        signedOut: {
            code: 'not_signed_in',
            title: 'Sign in to ' + name,
            message: name + ' is installed but not signed in. Sign in once, then the design agent can work.',
            steps: signInSteps,
        },
        expired: {
            code: 'not_signed_in',
            title: 'Your sign-in has expired',
            message: 'The sign-in to ' + name + ' is no longer valid. Sign in again.',
            steps: signInSteps,
        },
        usageLimit: {
            code: 'no_credit',
            title: 'Your ' + service + ' limit is reached',
            message: 'The usage limit of your ' + service + ' plan is reached. Wait until it resets or choose a larger plan, then continue.',
        },
        noCredit: {
            code: 'no_credit',
            title: 'No credit left',
            message: 'Your ' + service + ' account has no credit left. Add credit, then continue.',
        },
        rateLimit: {
            code: 'rate_limited',
            title: 'Too many requests',
            message: service + ' gets too many requests from this account right now. Wait a minute, then try again.',
        },
        model: {
            code: 'model_unavailable',
            title: 'This model is not available',
            message: 'Your ' + service + ' account cannot use this model. Choose another one.',
        },
        namedModel: {
            code: 'model_unavailable',
            title: 'This model is not available',
            message: 'Your ' + service + ' account cannot use the model %. Choose another one.',
        },
        offline: {
            code: 'unreachable',
            title: 'No connection to ' + service,
            message: name + ' could not reach the ' + service + ' service. Check the internet connection, then try again.',
        },
        silent: {
            code: 'timed_out',
            title: service + ' stopped answering',
            message: service + ' stopped answering, so the run was ended. Try again.',
        },
        slowStart: {
            code: 'timed_out',
            title: name + ' does not answer',
            message: name + ' started but did not answer in time. Try again in a moment.',
        },
        slowRun: {
            code: 'timed_out',
            title: 'The run took too long',
            message: 'The run timed out after %. Ask for a smaller change.',
        },
        slowSignIn: {
            code: 'timed_out',
            title: 'The sign-in took too long',
            message: 'The sign-in was not finished within %, so its link no longer works. Start it again.',
            steps: signInSteps,
        },
        signInFailed: {
            code: 'sign_in_failed',
            title: 'The sign-in did not finish',
            message: 'The sign-in to ' + name + ' did not finish. Start it again.',
            steps: signInSteps,
        },
        signInOffline: {
            code: 'sign_in_failed',
            title: 'The sign-in did not finish',
            message: name + ' could not reach the sign-in service. Check the internet connection, then start the sign-in again.',
            steps: signInSteps,
        },
        signInNotFound: {
            code: 'sign_in_failed',
            title: 'The sign-in was not found',
            message: name + ' finished signing in, but TendonAI could not find the sign-in. Start it again.',
            steps: signInSteps,
        },
        organization: {
            code: 'sign_in_failed',
            title: 'Use a personal account',
            message:
                'This account has no personal ' +
                service +
                ' plan that works on this server. The accounts of organizations are refused, because their settings could start programs here. Sign in with another account, or connect with an API key instead.',
        },
        noLink: {
            code: 'sign_in_failed',
            title: 'No sign-in link',
            message: name + ' did not show a sign-in link. Start the sign-in again. If that does not help, ' + name + ' needs an update.',
            steps: (commands) => [...updateSteps(commands), ...signInSteps(commands)],
        },
        tooLong: {
            code: 'context_too_long',
            title: 'Too much to read at once',
            message: 'The request is too long for this model. Ask for a smaller change or choose a larger model.',
        },
        cutOff: {
            code: 'context_too_long',
            title: 'The answer was too long',
            message: service + '’s answer became too long to finish. Ask for a smaller change.',
        },
        failed: {
            code: 'provider_failed',
            title: name + ' had a problem',
            message: name + ' could not finish this request. Try again in a moment.',
        },
        // Whoever uses a server cannot close its other programs, and nothing has to be repaired.
        serverOutOfMemory: {
            code: 'provider_failed',
            title: 'The server ran out of memory',
            message: 'The server ran out of memory and had to stop ' + name + '. Try again in a few minutes.',
        },
        service: {
            code: 'provider_failed',
            title: service + ' has a problem right now',
            message: 'The ' + service + ' service has a problem right now. Try again in a few minutes.',
        },
        stepLimit: {
            code: 'provider_failed',
            title: 'The step limit is reached',
            message: service + ' reached the step limit of one run before it finished. Ask it to continue, or ask for a smaller change.',
        },
        declined: {
            code: 'provider_failed',
            title: service + ' declined the request',
            message: service + ' declined this request. Describe the design in other words.',
        },
        interrupted: {
            code: 'provider_failed',
            title: 'The run was interrupted',
            message: name + ' was stopped before it finished. Try again.',
        },
        noTools: {
            code: 'provider_failed',
            title: name + ' cannot use the design tools',
            message: name + ' did not connect to the design tools of TendonAI. A rule of your organization can forbid that. Update ' + name + ', then try again.',
            steps: updateSteps,
        },
        // Whoever uses a server cannot update its programs.
        serverNoTools: {
            code: 'provider_failed',
            title: name + ' cannot use the design tools',
            message: name + ' did not connect to the design tools of this server. Try again. If it happens again, tell the people who run the server.',
        },
        noAnswer: {
            code: 'provider_failed',
            title: 'No answer from ' + name,
            message: name + ' ended without an answer. Try again.',
        },
        crashed: {
            code: 'provider_failed',
            title: name + ' stopped unexpectedly',
            message: name + ' stopped unexpectedly (%). Try again. If it happens again, update ' + name + '.',
            steps: updateSteps,
        },
    } satisfies Record<string, Failure>;
}

export type CommonFailure = keyof ReturnType<typeof commonFailures>;

/** A text of a tool and the failure behind it. A group in the pattern fills the gap in the message, so it must only match what is safe to show. */
export type Sign<Name extends string> = readonly [RegExp, Name];

/**
 * A sign with a status code besides its words. The code only counts next to a word for it, in brackets or at
 * the start of a line, because the number in a log can also be a time (10:40:08.512) or a line (main.rs:401:5).
 */
export const withStatus = (code: string, words: RegExp) =>
    new RegExp('(?:(?:status|error|http(?:/[\\d.]+)?|code|rejected)\\W{0,12}|^\\s*|\\((?=\\d+\\)))' + code + '\\b|' + words.source, 'im');

/** Looked at before everything else, because a tool without space for its files fails in many other ways as well. */
const DISK_FULL: Sign<CommonFailure> = [/ENOSPC|no space left|disk quota|disk[^\n]{0,30} is full/i, 'diskFull'];

// What the tools and the services behind them write when something fails. The first match wins, so the narrow ones come first.
const SIGNS: readonly Sign<CommonFailure>[] = [
    [/unexpected argument|unrecognized subcommand|invalid value [^\n]* for '-/i, 'outdated'],
    [/cannot use this model|unknown model|model_not_found|\bmodel\b[^\n]{0,80}(not found|not available|unavailable|does not exist|not supported)/i, 'model'],
    [/context.?(length|window)|(prompt|input|request) is too (long|large)|too many tokens/i, 'tooLong'],
    [/(sign-?in|log-?in|session|token|credentials?)\b[^\n]{0,60}(expired|revoked|no longer valid)|(sign|log) in again|re-?auth/i, 'expired'],
    [withStatus('401', /not (signed|logged) in|not authenticated|unauthenticated|unauthori[sz]ed|authentication (failed|required)|(incorrect|invalid) api key/), 'signedOut'],
    [/usage (limit|cap)|(hourly|daily|weekly|monthly|plan) (usage )?limit|quota|allowance/i, 'usageLimit'],
    [withStatus('402', /credit|payment required|billing|spend(ing)? limit|insufficient (funds|balance)/), 'noCredit'],
    [withStatus('429', /rate.?limit|too many requests/), 'rateLimit'],
    [
        /\bdns\b|failed to lookup|resolve host|ENOTFOUND|ECONN|connection (was )?(refused|reset|closed|failed|timed out|error)|(connect|network|tls|certificate) error|error sending request|network is unreachable|no internet|offline/i,
        'offline',
    ],
    [withStatus('5\\d\\d', /overloaded|at capacity|server error|bad gateway|service unavailable|gateway time-?out/), 'service'],
    [/timed? ?out|deadline|without output|no output for/i, 'silent'],
];

// Lines that say nothing about why a run failed.
const NOTICE = /^\s*(warning|warn|note|notice|info|hint)\b/i;

const START_FAILURES: Record<string, CommonFailure> = {
    ENOENT: 'missing',
    ENOTDIR: 'missing',
    EACCES: 'notExecutable',
    EPERM: 'notExecutable',
    EBADARCH: 'wrongProcessor',
    ENOEXEC: 'wrongProcessor',
    ENOMEM: 'outOfMemory',
    EAGAIN: 'outOfMemory',
    E2BIG: 'tooLong',
};

/** A time limit in words, for the gap in a message. */
export function minutes(ms: number) {

    const count = Math.max(1, Math.round(ms / 60_000));

    return count + (count === 1 ? ' minute' : ' minutes');
}

function fits({ message }: Failure, text: string) {

    const [before = '', after] = message.split('%');

    return after === undefined ? text === message : text.startsWith(before) && text.endsWith(after);
}

// Paths are shown the way people type them, which also keeps the name of the account out of the browser.
function shown(path: string) {

    const home = homedir() + '/';

    const inHome = path.startsWith(home);

    const rest = inHome ? path.slice(home.length) : path;

    // The shell expands ~ only outside of quotes.
    return (inHome ? '~/' : '') + (/^[\w./@%+:-]+$/.test(rest) ? rest : "'" + rest.replaceAll("'", "'\\''") + "'");
}

type Ending = { exit: Exit; diagnosis: string; heard: boolean; switched?: boolean };

type Failures = Readonly<Record<string, Failure>>;

type Own<Extra extends Failures> = {
    /** Failures that only this tool has. A name from the common ones replaces its text. */
    failures?: Extra;
    /** What only this tool writes; looked at before the common signs. */
    signs?: readonly Sign<CommonFailure | (keyof Extra & string)>[];
    /** Lines of this tool that say nothing about a failure. */
    notice?: RegExp;
};

/** The texts for everything that can go wrong with one tool, and the ways to find out what did. */
export function describeProblems<Extra extends Failures = Record<never, Failure>>(names: CliNames, { failures, signs = [], notice }: Own<Extra> = {}) {

    type FailureName = CommonFailure | (keyof Extra & string);

    const table = { ...commonFailures(names), ...failures } as Record<FailureName, Failure>;

    const list: Failure[] = Object.values(table);

    /** The error for a known failure. `detail` fills the gap in its message and must be safe to show. */
    function fail(name: FailureName, detail = ''): AgentError {

        const { message, code } = table[name];

        return new AgentError(
            message.replace('%', () => detail),
            code,
        );
    }

    /** What to tell the user about a failure of the tool: the text and the terminal commands that help. */
    function problem(code: AgentProblemCode, { executable, message, loginHome }: { executable?: string; message?: string; loginHome?: string } = {}): AgentProblem {

        const sameCode = list.filter((failure) => failure.code === code);

        const failure = sameCode.find((candidate) => message !== undefined && fits(candidate, message)) ?? sameCode[0] ?? table.failed;

        const file = executable ? shown(executable) : names.command;

        const tool = (loginHome && loginHome !== homedir() ? 'HOME=' + shown(loginHome) + ' ' : '') + file;

        return {
            code,
            title: failure.title,
            detail: (message ?? failure.message).slice(0, 600),
            steps: failure.steps?.({ file, tool }) ?? [],
            docsUrl: failure.docsUrl ?? (code.startsWith('cli_') ? names.docsUrl : undefined),
        };
    }

    /** The failure behind a text of the tool, when it is a known one. The text itself never leaves this function. `model` is the one that was asked for. */
    function explain(text: string, { model }: { model?: string } = {}): AgentError | undefined {

        const relevant = text
            .split('\n')
            .filter((line) => !NOTICE.test(line) && !notice?.test(line))
            .join('\n');

        for (const [sign, name] of [DISK_FULL, ...signs, ...SIGNS]) {

            const found = sign.exec(relevant);

            if (!found) continue;

            if (name !== 'model') return fail(name, found[1]);

            // Only a well-formed name is repeated, not the list of every model that follows it.
            const named = ModelIdZod.safeParse(model ?? /cannot use this model: (\S+?)\.?(\s|$)/i.exec(relevant)?.[1]);

            return named.success ? fail('namedModel', named.data) : fail('model');
        }

        return undefined;
    }

    /** Why a program did not start or was killed right away. Nothing when it ran. `switched`: setpriv started it as another user. */
    function startFailure({ exit, diagnosis, heard, switched }: Ending): AgentError | undefined {

        const { error, signal, code, outOfMemory } = exit;

        if (error) {

            const name = START_FAILURES[error.code ?? ''];

            // Then it is setpriv that is missing, because it is the program that was started.
            if (switched) return fail('userSwitch');

            // Bun and Node know this error of macOS under different names.
            if (/bad cpu type/i.test(error.message) || Math.abs(error.errno ?? 0) === 86) return fail('wrongProcessor');

            return fail(name ?? 'broken');
        }

        if (switched && /^setpriv: /m.test(diagnosis)) {

            // It ends with 127 for a filter that it cannot load too.
            if (code === 127 && /^setpriv: failed to execute /m.test(diagnosis)) return fail('missing');

            return fail(code === 126 ? 'notExecutable' : 'userSwitch');
        }

        // The shell in front of setpriv found none.
        if (switched && code && /^sh: .*\bsetpriv: /m.test(diagnosis)) return fail('userSwitch');

        if (signal === 'SIGILL') return fail('wrongProcessor');

        if (signal === 'SIGKILL') return fail(switched || outOfMemory ? 'serverOutOfMemory' : !heard && process.platform === 'darwin' ? 'stoppedAtStart' : 'outOfMemory');

        return undefined;
    }

    /** Why a program ended with a failure that it did not explain. */
    function crash({ code, signal, outOfMemory }: Exit): AgentError {

        if (outOfMemory) return fail('serverOutOfMemory');

        return fail('crashed', signal ? 'signal ' + signal : 'exit code ' + code);
    }

    return { names, fail, problem, explain, startFailure, crash };
}

/** What the shared parts need to know about the failures of a tool. */
export type CliProblems = ReturnType<typeof describeProblems<Record<never, Failure>>>;
