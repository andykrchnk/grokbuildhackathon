import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { minutes } from './cli-problems.ts';
import { start } from './cli-process.ts';
import { crash, explain, fail, startFailure } from './grok-problems.ts';
import { environment, prepareHome } from './grok-process.ts';

import type { CliSignIn, RunAs } from './index.ts';

export type GrokAuthOptions = {
    executable: string;
    loginHome: string;
    /** From `shareRuntime`. */
    runtime?: string;
    runAs?: RunAs;
    /** How long the user has to finish in the browser. */
    timeoutMs?: number;
    /** How long the CLI has to show its link. */
    linkMs?: number;
};

export type GrokLoginSession = CliSignIn;

// The CLI files each sign-in under the service it came from. The public one, which servers install, writes
// `https://auth.x.ai::<client>`; the one that shares its sign-in with Cursor writes a name of its own. API
// keys (`xai::api_key`) stand in the same file, and so can sign-ins from before the current service, whose
// names have no client and which the CLI ignores.
const SIGN_IN = /^(cursor::session|https:\/\/[^\s:]+(:\d+)?::\S+)$/;

function sessionsIn(data: object): unknown[] {

    // Docs and older fixtures nest it.
    const older = 'cursorAuth' in data && data.cursorAuth && typeof data.cursorAuth === 'object' && 'session' in data.cursorAuth ? [data.cursorAuth.session] : [];

    return [...Object.entries(data).flatMap(([name, entry]) => (SIGN_IN.test(name) ? [entry] : [])), ...older];
}

function hasCredential(session: unknown) {

    if (!session || typeof session !== 'object') return false;

    const refresh = 'refresh_token' in session && typeof session.refresh_token === 'string' && session.refresh_token.length > 0;

    const key = 'key' in session && typeof session.key === 'string' && session.key.length > 0;

    return refresh || key;
}

/** Whether a sign-in is stored. Cheap enough for polling; only `check` asks the CLI. */
export async function status({ loginHome }: Pick<GrokAuthOptions, 'loginHome'>): Promise<{ signedIn: boolean }> {

    if (!isAbsolute(loginHome)) throw fail('wrongHome');

    try {

        const raw = await readFile(join(loginHome, '.grok', 'auth.json'), 'utf8');

        const data: unknown = JSON.parse(raw);

        return { signedIn: Boolean(data && typeof data === 'object' && sessionsIn(data).some(hasCredential)) };
    } catch {

        return { signedIn: false };
    }
}

const SIGN_IN_HOSTS = ['cursor.com', 'x.ai', 'grok.com'];

/** The sign-in link in a line of the CLI. Any other address is ignored, because the app opens the link for the user. */
function parseLoginUrl(line: string) {

    for (const [text] of stripVTControlCharacters(line).matchAll(/https:\/\/[^\s"'<>]+/g)) {

        const url = URL.parse(text);

        if (!url || url.username || url.password || url.port) continue;

        if (SIGN_IN_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))) return url.href;
    }

    return undefined;
}

const SIGN_IN_TIME = 5 * 60_000;

const LINK_TIME = 30_000;

async function begin({ executable, loginHome, runtime, runAs, timeoutMs = SIGN_IN_TIME, linkMs = LINK_TIME }: GrokAuthOptions, forget: () => void): Promise<GrokLoginSession> {

    await prepareHome(loginHome, runAs).catch(() => Promise.reject(fail('wrongHome')));

    const link = Promise.withResolvers<string>();

    // The device flow needs no code and no port on this computer, so it also works on a server.
    // The CLI writes its link to stderr.
    const program = start({
        executable,
        args: ['login', '--device-code'],
        cwd: loginHome,
        env: environment(loginHome, { runtime }),
        runAs,
        onErrorLine: offer,
    });

    let reason: Error | undefined;

    function offer(line: string) {

        const url = parseLoginUrl(line);

        if (url) link.resolve(url);
    }

    function end(cause: Error) {

        reason ??= cause;
        // A new sign-in may start right away, while the old one is still ending.
        forget();
        link.reject(reason);
        program.stop();
    }

    const linkTimer = setTimeout(() => end(fail('noLink')), linkMs);

    const timer = setTimeout(() => end(fail('slowSignIn', minutes(timeoutMs))), timeoutMs);

    async function finish() {

        for await (const line of program.lines()) offer(line);

        const exit = await program.exited;

        clearTimeout(linkTimer);
        clearTimeout(timer);
        forget();

        if (reason) throw reason;

        const failure = startFailure({ exit, diagnosis: program.diagnosis(), heard: program.diagnosis() !== '', switched: Boolean(runAs) });

        if (failure) throw failure;

        if (exit.code === 0) {

            // Without this the page would only ask for the sign-in again, and nobody would know why.
            if (!(await status({ loginHome })).signedIn) throw fail('signInNotFound');

            return;
        }

        const known = explain(program.diagnosis());

        if (!known && exit.outOfMemory) throw crash(exit);

        // A lost connection has its own text. Everything else is one failed sign-in to the user.
        throw known?.code === 'cli_outdated' || known?.code === 'cli_broken' ? known : fail(known?.code === 'unreachable' ? 'signInOffline' : 'signInFailed');
    }

    const done = finish();

    done.then(
        () => link.reject(fail('noLink')),
        (error: unknown) => link.reject(error),
    );

    const url = await link.promise;

    clearTimeout(linkTimer);

    return { url, done, cancel: () => end(new DOMException('The sign-in was cancelled', 'AbortError')) };
}

const active = new Map<string, Promise<GrokLoginSession>>();

/** Starts a sign-in, or returns the one that already waits for the user in this home. */
export function login(options: GrokAuthOptions): Promise<GrokLoginSession> {

    const { executable, loginHome } = options;

    if (!isAbsolute(executable)) return Promise.reject(fail('wrongPath'));

    if (!isAbsolute(loginHome)) return Promise.reject(fail('wrongHome'));

    const waiting = active.get(loginHome);

    if (waiting) return waiting;

    const session: Promise<GrokLoginSession> = begin(options, () => {

        if (active.get(loginHome) === session) active.delete(loginHome);
    });

    active.set(loginHome, session);

    // Covers a home that cannot be used, which fails before the CLI starts.
    session.catch(() => {

        if (active.get(loginHome) === session) active.delete(loginHome);
    });

    return session;
}

export const $$grokAuth = { status, login } as const;
