import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseEnv } from 'node:util';

import { z } from 'zod';

import { isLoopbackAddress, isLoopbackRequest } from './request.ts';

import type { Auth } from './auth.ts';
import type { ExtraSignIn } from './http.ts';

// The parts of the local development mode; local.ts puts them together. main.ts must never
// import this file (local-mode.test.ts checks that).

type Env = Record<string, string | undefined>;

// The only variables the local mode takes from the shell or .env.local. The database address
// is not among them, so there is nothing to connect to.
const AGENT_VARIABLES = [
    'AGENT_PROVIDER',
    'ANTHROPIC_API_KEY',
    'CLAUDE_MODEL',
    'CLAUDE_EFFORT',
    'GROK_BIN',
    'GROK_LOGIN_HOME',
    'GROK_MODEL',
    'GROK_REASONING_EFFORT',
    'XAI_API_KEY',
];

/** What the demo takes from there: only where the CLI and its sign-in are. */
const CLI_VARIABLES = ['GROK_BIN', 'GROK_LOGIN_HOME'];

/** Settings from the shell, or from .env.local where the shell has none. */
function pickEnv(names: readonly string[], shell: Env, envFile: string | undefined): Env {

    const file: Env = envFile === undefined ? {} : parseEnv(envFile);

    const env: Env = {};

    for (const name of names) {

        const value = shell[name]?.trim() || file[name]?.trim();

        if (value) env[name] = value;
    }

    return env;
}

/** Where to look for a command line tool that the user has installed. */
export function readCliEnv(shell: Env, envFile: string | undefined): Env {

    return { ...pickEnv(CLI_VARIABLES, shell, envFile), PATH: shell.PATH };
}

function hasCredentials(env: Env) {

    if (env.AGENT_PROVIDER === 'claude') return Boolean(env.ANTHROPIC_API_KEY);

    if (env.AGENT_PROVIDER === 'grok') return Boolean(env.GROK_BIN && (env.GROK_LOGIN_HOME || env.XAI_API_KEY));

    return env.AGENT_PROVIDER === 'disabled' || env.AGENT_PROVIDER === 'demo';
}

/**
 * The agent settings of the local mode: the shell wins over .env.local. Without usable
 * credentials the scripted demo provider answers, so chat works on every computer.
 */
export function readAgentEnv(shell: Env, envFile: string | undefined): Env {

    const env = pickEnv(AGENT_VARIABLES, shell, envFile);

    if (!env.AGENT_PROVIDER && env.ANTHROPIC_API_KEY) env.AGENT_PROVIDER = 'claude';

    return hasCredentials(env) ? env : { ...env, AGENT_PROVIDER: 'demo' };
}

const AccountZod = z.object({ username: z.string(), password: z.string().min(12), sessionSecret: z.string().min(32) });

/** The account of this computer. Created with a random password on the first start. */
export function openLocalAccount(file: string) {

    if (!existsSync(file)) {

        const account = { username: 'local', password: randomBytes(18).toString('base64url'), sessionSecret: randomBytes(32).toString('base64url') };

        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(account, null, 4) + '\n', { mode: 0o600, flag: 'wx' });
    }

    return AccountZod.parse(JSON.parse(readFileSync(file, 'utf8')));
}

const LOCAL_SIGN_IN = '/auth/local';

/**
 * One-click sign-in for the developer at this computer. It refuses to exist in production
 * or on a server other computers can reach, and answers only requests that were made from
 * this computer to this computer. Everyone else gets the usual 404.
 */
export function createLocalSignIn({ auth, username, nodeEnv, hostname }: { auth: Auth; username: string; nodeEnv: string | undefined; hostname: string }): ExtraSignIn {

    if (nodeEnv === 'production') throw new Error('The local sign-in must not run in production');

    if (!isLoopbackAddress(hostname)) throw new Error('The local sign-in needs a server that listens on this computer only');

    return (request, peer) => {

        if (new URL(request.url).pathname !== LOCAL_SIGN_IN || !isLoopbackRequest(request, peer)) return undefined;

        if (request.method === 'GET') return Response.json({ available: true });

        return request.method === 'POST' ? auth.startSession(username) : undefined;
    };
}
