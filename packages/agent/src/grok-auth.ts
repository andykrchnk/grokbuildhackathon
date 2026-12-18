import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

export type GrokAuthOptions = {
    executable: string;
    loginHome: string;
};

export type GrokLoginSession = {
    url: string;
    done: Promise<boolean>;
    cancel: () => void;
};

function requireAbsolute(path: string, label: string) {

    if (!isAbsolute(path)) throw new Error(label + ' must be absolute');
}

function authPath(loginHome: string) {

    return join(loginHome, '.grok', 'auth.json');
}

function sessionFromAuth(data: object): object | undefined {

    // Current Grok Build CLI stores the SpaceXSI/Cursor session under this key.
    if ('cursor::session' in data && data['cursor::session'] && typeof data['cursor::session'] === 'object') return data['cursor::session'];

    // Older fixture / docs-shaped layout.
    if (
        'cursorAuth' in data &&
        data.cursorAuth &&
        typeof data.cursorAuth === 'object' &&
        'session' in data.cursorAuth &&
        data.cursorAuth.session &&
        typeof data.cursorAuth.session === 'object'
    ) {

        return data.cursorAuth.session;
    }

    return undefined;
}

function hasCredential(session: object) {

    const refresh = 'refresh_token' in session && typeof session.refresh_token === 'string' && session.refresh_token.length > 0;

    const key = 'key' in session && typeof session.key === 'string' && session.key.length > 0;

    return refresh || key;
}

async function status({ loginHome }: Pick<GrokAuthOptions, 'loginHome'>): Promise<{ signedIn: boolean }> {

    requireAbsolute(loginHome, 'GROK_LOGIN_HOME');

    try {

        const raw = await readFile(authPath(loginHome), 'utf8');

        const data: unknown = JSON.parse(raw);

        if (!data || typeof data !== 'object') return { signedIn: false };

        const session = sessionFromAuth(data);

        return { signedIn: Boolean(session && hasCredential(session)) };
    } catch {

        return { signedIn: false };
    }
}

function parseLoginUrl(line: string) {

    const match = line.match(/https:\/\/\S+/);

    return match?.[0];
}

let active: { child: ChildProcessWithoutNullStreams; url?: string; cancel: () => void; done: Promise<boolean> } | undefined;

async function login({ executable, loginHome }: GrokAuthOptions): Promise<GrokLoginSession> {

    requireAbsolute(executable, 'GROK_BIN');
    requireAbsolute(loginHome, 'GROK_LOGIN_HOME');

    if (active?.url) return { url: active.url, done: active.done, cancel: active.cancel };

    if (active) throw new Error('A Grok login is already in progress');

    const child = spawn(executable, ['login', '--oauth'], {
        cwd: loginHome,
        env: {
            HOME: loginHome,
            PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
            GROK_MANAGED_MCPS_ENABLED: 'false',
            GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
            GROK_CURSOR_MCPS_ENABLED: 'false',
            GROK_CLAUDE_MCPS_ENABLED: 'false',
            GROK_CODEX_MCPS_ENABLED: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    const cancel = () => {

        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    };

    const done = new Promise<boolean>((resolve, reject) => {

        child.once('error', (error) => {

            if (active?.child === child) active = undefined;
            reject(error);
        });

        child.once('close', (code) => {

            if (active?.child === child) active = undefined;
            resolve(code === 0);
        });
    });

    active = { child, cancel, done };

    const stdout = createInterface({ input: child.stdout });

    const stderr = createInterface({ input: child.stderr });

    const timeout = setTimeout(cancel, 300_000);

    void done.finally(() => {

        clearTimeout(timeout);
        stdout.close();
        stderr.close();
    });

    try {

        const url = await new Promise<string>((resolve, reject) => {

            let settled = false;

            const finish = (fn: () => void) => {

                if (settled) return;
                settled = true;
                stdout.off('line', onLine);
                stderr.off('line', onLine);
                fn();
            };

            const onLine = (line: string) => {

                const found = parseLoginUrl(line);

                if (found) finish(() => resolve(found));
            };

            stdout.on('line', onLine);
            stderr.on('line', onLine);

            void done.then(
                () => finish(() => reject(new Error('Grok login did not provide a sign-in URL'))),
                (error) => finish(() => reject(error instanceof Error ? error : new Error('Grok login did not finish'))),
            );
        });

        if (active?.child === child) active.url = url;

        return { url, done, cancel };
    } catch (error) {

        cancel();

        if (active?.child === child) active = undefined;
        throw error;
    }
}

export const $$grokAuth = { status, login } as const;
