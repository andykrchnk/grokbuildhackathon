import { homedir } from 'node:os';

import { expect, test } from 'bun:test';

import { AgentProblemCodeZod, AgentProblemZod } from '@repo/types';

import { UNKNOWN_FLAG } from './grok-fixture.ts';
import { crash, explain, fail, problem, startFailure } from './grok-problems.ts';

test.each([
    [UNKNOWN_FLAG, 'cli_outdated'],
    ["error: invalid value 'workspace' for '--sandbox <PROFILE>': unknown profile", 'cli_outdated'],
    ['Your team administrator has disabled headless mode for this team.', 'not_allowed'],
    ['error: this sandbox could not enforce its deny list on Linux', 'cli_broken'],
    ['warning: something else\nwarning: another\nerror: sandbox could not be applied: Operation not permitted', 'cli_broken'],
    ['Error: Not signed in. Run `grok login` to authenticate.', 'not_signed_in'],
    ['You are not authenticated.', 'not_signed_in'],
    ['HTTP 401 Unauthorized', 'not_signed_in'],
    ['Your session has expired. Please sign in again.', 'not_signed_in'],
    ['You have reached your weekly usage limit. It resets on Monday.', 'no_credit'],
    ['Monthly limit reached for this plan', 'no_credit'],
    ['402 Payment Required: out of credits', 'no_credit'],
    ['429 Too Many Requests', 'rate_limited'],
    ['rate_limit_exceeded', 'rate_limited'],
    ['The prompt is too long: 300000 tokens > 256000 maximum', 'context_too_long'],
    ['error sending request for url (https://api2.cursor.sh/): dns error: failed to lookup address information', 'unreachable'],
    ['connect ECONNREFUSED 127.0.0.1:443', 'unreachable'],
    ['503 Service Unavailable', 'provider_failed'],
    ['The model is overloaded, please retry', 'provider_failed'],
    ['The model produced no output for 300 seconds', 'timed_out'],
] as const)('explains %j', (text, code) => {

    const error = explain(text);

    expect(error?.code).toBe(code);
    expect(problem(code, { message: error?.message }).detail).toBe(error!.message);
});

test('an expired sign-in has a text of its own', () => {

    const expired = explain('Your session has expired');

    expect(expired?.message).toBe(fail('expired').message);
    expect(problem('not_signed_in', { message: expired?.message }).title).toBe('Your sign-in has expired');
    expect(problem('not_signed_in').title).toBe('Sign in to Grok Build');
});

test('a refused key is not a missing sign-in', () => {

    expect(explain('HTTP 401 Unauthorized', { apiKey: 'xai-secret' })?.code).toBe('key_refused');
    expect(explain('You are not authenticated.', { apiKey: 'xai-secret' })?.code).toBe('key_refused');
});

test('names the model and never the list of all models', () => {

    const text = 'Cannot use this model: grok-9. Available models: auto, grok-4.7, composer-2.5, gpt-5.5';

    for (const error of [explain(text), explain(text, { model: 'grok-9' })]) {

        expect(error?.code).toBe('model_unavailable');
        expect(error?.message).toContain('grok-9');
        expect(error?.message).not.toContain('composer');
    }

    expect(explain('unknown model', { model: '<b>x</b>' })?.message).not.toContain('<b>');
});

test('says nothing about texts it does not know, and ignores notices', () => {

    expect(explain('something odd happened')).toBeUndefined();
    expect(explain('')).toBeUndefined();
    expect(explain('warning: sandbox could not be applied: no reason\nNote: rate limits have changed\nA new version of grok is available')).toBeUndefined();
});

test('never repeats the text of the CLI', () => {

    const secret = 'https://user:pw@api.x.ai/?token=tok-secret /Users/somebody/.grok/auth.json';

    for (const text of ['401 Unauthorized ', '429 ', 'connection refused ', 'usage limit ', 'unknown model ', 'sandbox failed ', '503 ']) {

        const { message } = explain(text + secret)!;

        for (const part of ['tok-secret', 'somebody', 'https://', 'auth.json']) expect(message).not.toContain(part);
    }
});

const exit = (rest: object) => ({ exit: { code: null, signal: null, ...rest }, diagnosis: '', heard: false });

const errno = (code: string, message = code) => Object.assign(new Error(message), { code });

test.each([
    [errno('ENOENT'), 'cli_missing', 'did not find'],
    [errno('EACCES'), 'cli_broken', 'not allowed to run'],
    [errno('ENOEXEC'), 'cli_broken', 'another type of processor'],
    [errno('EBADARCH'), 'cli_broken', 'another type of processor'],
    [errno('Unknown system error -86', 'spawn Unknown system error -86: Bad CPU type in executable'), 'cli_broken', 'another type of processor'],
    [errno('EWEIRD'), 'cli_broken', 'does not start'],
] as const)('explains the start failure %s', (error, code, words) => {

    const failure = startFailure(exit({ error }));

    expect(failure?.code).toBe(code);
    expect(failure?.message).toContain(words);
});

test('a CLI that is killed at once was stopped by macOS, or by a full memory elsewhere', () => {

    const atStart = startFailure(exit({ signal: 'SIGKILL' }));

    const later = startFailure({ ...exit({ signal: 'SIGKILL' }), heard: true });

    expect(atStart?.code).toBe('cli_broken');
    expect(atStart?.message).toContain(process.platform === 'darwin' ? 'macOS' : 'memory');
    expect(later?.message).toContain('memory');
    expect(startFailure(exit({ signal: 'SIGILL' }))?.message).toContain('processor');
    expect(startFailure(exit({ code: 1 }))).toBeUndefined();
});

test('tells a missing CLI from a missing setpriv', () => {

    const switched = { switched: true, heard: false };

    expect(startFailure({ ...exit({ error: errno('ENOENT') }), switched: true })?.message).toContain('setpriv');
    expect(startFailure({ ...switched, exit: { code: 127, signal: null }, diagnosis: 'setpriv: failed to execute /x/grok: No such file or directory' })?.code).toBe('cli_missing');
    expect(startFailure({ ...switched, exit: { code: 126, signal: null }, diagnosis: 'setpriv: failed to execute /x/grok: Permission denied' })?.message).toContain(
        'not allowed to run',
    );
    expect(startFailure({ ...switched, exit: { code: 1, signal: null }, diagnosis: 'setpriv: setresuid failed: Operation not permitted' })?.message).toContain('setpriv');

    // The tool is there. What keeps it from starting other programs could not be set up.
    for (const said of ['setpriv: cannot open /tmp/tendon-tools-1/filter.bpf: No such file or directory', 'setpriv: Seccomp non-functional: Invalid argument'])
        expect(startFailure({ ...switched, exit: { code: 127, signal: null }, diagnosis: said })?.message).toContain('setpriv');

    // On Linux a shell starts setpriv. Debian and Fedora say it in other words.
    for (const said of ['sh: 1: exec: setpriv: not found', 'sh: line 1: exec: setpriv: not found'])
        expect(startFailure({ ...switched, exit: { code: 127, signal: null }, diagnosis: said })?.message).toContain('setpriv');
});

test('on a server a full memory has a text of its own, which is no fault of the CLI', () => {

    const killed = startFailure({ ...exit({ signal: 'SIGKILL' }), heard: true, switched: true });

    expect(killed).toMatchObject({ code: 'provider_failed', message: 'The server ran out of memory and had to stop Grok Build. Try again in a few minutes.' });
    expect(startFailure(exit({ signal: 'SIGKILL', outOfMemory: true }))?.message).toBe(killed!.message);
    expect(problem('provider_failed', { message: killed!.message })).toMatchObject({ title: 'The server ran out of memory', steps: [] });

    // The kernel stopped what the CLI had started, so the CLI only says that it ended.
    expect(crash({ code: 1, signal: null, outOfMemory: true }).message).toBe(killed!.message);
    expect(problem('provider_failed').title).toBe('Grok Build had a problem');
});

test('a crash names its exit code or signal', () => {

    expect(crash({ code: 101, signal: null }).message).toContain('exit code 101');
    expect(crash({ code: null, signal: 'SIGSEGV' }).message).toContain('signal SIGSEGV');
    expect(problem('provider_failed', { message: crash({ code: 101, signal: null }).message }).title).toBe('Grok Build stopped unexpectedly');
});

test('every code has a valid text', () => {

    for (const code of AgentProblemCodeZod.options) {

        const made = problem(code, { executable: homedir() + '/.local/bin/grok', loginHome: homedir() + '/separate home' });

        expect(AgentProblemZod.parse(made)).toEqual(made);
        expect(made.detail).not.toContain('%');
        expect(made.detail).not.toContain('!');
        expect(JSON.stringify(made)).not.toContain(homedir());
    }
});

test('the steps work when they are pasted into a terminal', () => {

    const executable = homedir() + '/.local/bin/grok';

    expect(problem('cli_missing').steps).toEqual(['curl -fsSL https://x.ai/cli/install.sh | bash']);
    expect(problem('cli_outdated', { executable }).steps).toEqual(['~/.local/bin/grok update']);
    expect(problem('not_signed_in', { executable, loginHome: homedir() }).steps).toEqual(['~/.local/bin/grok login --device-code']);
    expect(problem('not_signed_in', { executable, loginHome: homedir() + '/.local/share/own' }).steps).toEqual(['HOME=~/.local/share/own ~/.local/bin/grok login --device-code']);
    expect(problem('cli_broken', { executable: "/opt/it's here/grok", message: fail('notExecutable').message }).steps).toEqual(["chmod +x '/opt/it'\\''s here/grok'"]);
});
