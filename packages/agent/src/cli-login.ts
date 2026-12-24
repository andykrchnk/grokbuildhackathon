import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { minutes, type CliProblems } from './cli-problems.ts';
import { prepareFolder, start, type Launch } from './cli-process.ts';

import type { CliSignIn } from './index.ts';

// Signing in to a tool through the app. The tool shows a link, and the user finishes in a browser on any computer.

/** What is special about the sign-in of one tool. */
export type LoginSteps = {
    args: readonly string[];
    /** The folder below the home in which the tool keeps its sign-in. */
    folder: string;
    /** Only links to these hosts and what lies below them reach the user, because the app opens them. */
    hosts: readonly string[];
    /** The code that the user types in on the page. The tool writes it after the link, alone on a line. */
    code?: RegExp;
    /** The page ends with a code, which the tool waits for on stdin. */
    asksForCode?: boolean;
    /** How long the user has to finish in the browser. */
    timeoutMs: number;
    /** How long the tool has to show its link. */
    linkMs?: number;
};

type Login = Pick<Launch, 'executable' | 'env' | 'runAs'> & {
    loginHome: string;
    /** Whether a sign-in is there now. */
    isStored(): Promise<boolean>;
} & Partial<Pick<LoginSteps, 'timeoutMs' | 'linkMs'>>;

const LINK_TIME = 30_000;

/** The first link in a line that leads to one of the hosts. */
function findLink(line: string, hosts: readonly string[]) {

    for (const [text] of line.matchAll(/https:\/\/[^\s"'<>]+/g)) {

        const url = URL.parse(text);

        if (!url || url.username || url.password || url.port) continue;

        if (hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))) return url.href;
    }

    return undefined;
}

/** The failures that say more than that the sign-in did not finish. */
const TELLING: ReadonlySet<string | undefined> = new Set(['cli_outdated', 'cli_broken', 'sign_in_failed']);

/** Makes the function that signs in to one tool. */
export function defineLogin({ fail, explain, startFailure, crash }: CliProblems, { args, folder, hosts, code: codeShape, asksForCode, ...times }: LoginSteps) {

    async function begin(login: Login, forget: () => void): Promise<CliSignIn> {

        const { executable, loginHome, env, runAs, isStored, timeoutMs = times.timeoutMs, linkMs = times.linkMs ?? LINK_TIME } = login;

        await prepareFolder(join(loginHome, folder), runAs).catch(() => Promise.reject(fail('wrongHome')));

        const shown = Promise.withResolvers<Pick<CliSignIn, 'url' | 'code'>>();

        const program = start({ executable, args, cwd: loginHome, env, runAs, talks: asksForCode, onErrorLine: offer });

        let reason: Error | undefined;

        let url: string | undefined;

        function offer(line: string) {

            const text = stripVTControlCharacters(line).trim();

            const code = url && codeShape?.exec(text)?.[0];

            url ??= findLink(text, hosts);

            if (url && (code || !codeShape)) shown.resolve({ url, ...(code ? { code } : {}) });
        }

        function end(cause: Error) {

            reason ??= cause;
            // A new sign-in may start right away, while the old one is still ending.
            forget();
            shown.reject(reason);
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

            const diagnosis = program.diagnosis();

            const failure = startFailure({ exit, diagnosis, heard: Boolean(url) || diagnosis !== '', switched: Boolean(runAs) });

            if (failure) throw failure;

            if (exit.code === 0) {

                // Without this the page would only ask for the sign-in again, and nobody would know why.
                if (!(await isStored())) throw fail('signInNotFound');

                return;
            }

            const known = explain(diagnosis);

            if (!known && exit.outOfMemory) throw crash(exit);

            // A lost connection has its own text. Everything else is one failed sign-in to the user.
            throw known && TELLING.has(known.code) ? known : fail(known?.code === 'unreachable' ? 'signInOffline' : 'signInFailed');
        }

        const done = finish();

        done.then(
            () => shown.reject(fail('noLink')),
            (error: unknown) => shown.reject(error),
        );

        const page = await shown.promise;

        clearTimeout(linkTimer);

        let answered = false;

        function submit(code: string) {

            // One line of plain characters: a line end inside would answer the next question as well.
            const line = code.replace(/[^\x21-\x7e]/g, '');

            if (answered || !line) return;
            answered = true;
            program.write(line + '\n');
        }

        return { ...page, ...(asksForCode ? { submit } : {}), done, cancel: () => end(new DOMException('The sign-in was cancelled', 'AbortError')) };
    }

    const active = new Map<string, Promise<CliSignIn>>();

    /** Starts a sign-in, or returns the one that already waits for the user in this home. */
    return function login(options: Login): Promise<CliSignIn> {

        const { loginHome } = options;

        const waiting = active.get(loginHome);

        if (waiting) return waiting;

        const forget = () => {

            if (active.get(loginHome) === session) active.delete(loginHome);
        };

        const session = begin(options, forget);

        active.set(loginHome, session);

        // Covers a home that cannot be used, which fails before the tool starts.
        session.catch(forget);

        return session;
    };
}

/** No sign-in is that large. */
const MAX_SIGN_IN_BYTES = 1024 * 1024;

/**
 * The JSON of a file in a folder of a home; undefined for everything else in its place. A server reads this as root
 * while the files belong to a user it does not trust, so no link is followed and no pipe can hold it up.
 */
export async function readStored(loginHome: string, folder: string, file: string): Promise<unknown> {

    if (!isAbsolute(loginHome)) return undefined;

    try {

        const place = await lstat(join(loginHome, folder));

        if (!place.isDirectory()) return undefined;

        const handle = await open(join(loginHome, folder, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

        try {

            const info = await handle.stat();

            // The folder could have become a link by now. Then the file has another owner.
            if (!info.isFile() || info.size > MAX_SIGN_IN_BYTES || info.uid !== place.uid) return undefined;

            const { buffer, bytesRead } = await handle.read(Buffer.alloc(info.size), 0, info.size, 0);

            return JSON.parse(buffer.toString('utf8', 0, bytesRead));
        } finally {

            await handle.close();
        }
    } catch {

        return undefined;
    }
}
