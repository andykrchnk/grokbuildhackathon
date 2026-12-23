import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readServerProvider } from './agent-provider.ts';
import { createDemoProvider } from './demo-provider.ts';
import { createComputerGrok } from './grok-host.ts';
import { exitWith, startServer, type StartOptions } from './http.ts';
import { openConnectionFile } from './local-connections.ts';
import { openLocalDb } from './local-db.ts';
import { createLocalSignIn, openLocalAccount, readAgentEnv, readCliEnv } from './local-mode.ts';
import { createOwnTools } from './own-tools.ts';
import { isLoopbackAddress } from './request.ts';

// The entry point on the user's own computer, in two modes. `pnpm dev:local` is for
// development: it has a sign-in and takes the agent settings from .env.local. `pnpm demo`
// (--demo) is for trying TendonAI: no sign-in, a folder of its own, and the page asks which
// AI provider to use. Designs, chats and experiment files live in the git-ignored .local
// folder. Neither mode can reach the shared database: this file and everything it imports
// open no connection (tested), and the address is dropped below in case the shell or Bun
// loaded one.

const HOSTNAME = '127.0.0.1';

const demo = process.argv.includes('--demo');

if (process.env.NODE_ENV === 'production') exitWith('The local development server must not run in production. Start src/main.ts instead.');

const host = process.env.HOST?.trim();

if (demo && host && host !== 'localhost' && !isLoopbackAddress(host))
    exitWith('HOST is set to ' + host + ', but the demo has no sign-in and runs only on this computer. Remove HOST from the environment, then start again.');

for (const name of Object.keys(process.env)) if (name.startsWith('MONGO')) delete process.env[name];

const repository = fileURLToPath(new URL('../../../', import.meta.url));

const folder = join(repository, demo ? '.local/demo' : '.local');

const envFile = join(repository, '.env.local');

const settings = existsSync(envFile) ? readFileSync(envFile, 'utf8') : undefined;

// Docker is optional here: the CAD compiler runs as a child process.
process.env.CAD_RUNTIME ??= 'process';

async function signInOptions(): Promise<Pick<StartOptions, 'env' | 'open' | 'extraSignIn'>> {

    const env = { PATH: process.env.PATH };

    if (demo) return { env, open: true };

    const account = openLocalAccount(join(folder, 'account.json'));

    return {
        env: {
            ...env,
            REQUIRE_AUTH: '1',
            ALLOWED_USERS: account.username + ':' + (await Bun.password.hash(account.password)),
            SESSION_SECRET: account.sessionSecret,
        },
        extraSignIn: (auth) => createLocalSignIn({ auth, username: account.username, nodeEnv: process.env.NODE_ENV, hostname: HOSTNAME }),
    };
}

/** The provider the settings name. The demo has none, because there the user chooses. */
function settingsProvider() {

    if (demo) return undefined;

    const env = readAgentEnv(process.env, settings);

    console.log(`Local development mode: data in .local/, design agent "${env.AGENT_PROVIDER}" until you connect another one.`);

    return env.AGENT_PROVIDER === 'demo' ? { id: 'demo' as const, provider: createDemoProvider() } : readServerProvider(env);
}

const database = openLocalDb(join(folder, 'data.json'));

await startServer({
    ...(await signInOptions()),
    db: database.db,
    closeDb: database.close,
    root: join(folder, 'experiments'),
    hostname: HOSTNAME,
    port: Number(process.env.PORT) || 3005,
    connections: {
        place: 'computer',
        store: openConnectionFile(join(folder, 'connections.json')),
        server: settingsProvider(),
        demo: () => createDemoProvider(),
        grok: createComputerGrok({ env: readCliEnv(process.env, settings), home: homedir() }),
        tools: createOwnTools({ env: process.env, home: homedir() }),
    },
});
