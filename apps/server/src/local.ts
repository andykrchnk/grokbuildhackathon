import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAgentAuth, type AgentAuth } from './agent-auth.ts';
import { createAgentProvider } from './agent-provider.ts';
import { exitWith, startServer } from './http.ts';
import { openLocalDb } from './local-db.ts';
import { createLocalSignIn, openLocalAccount, readAgentEnv } from './local-mode.ts';

// The entry point for development on this computer: `pnpm dev:local`. Its designs, chats,
// account and experiment files live in the git-ignored .local folder. It cannot reach the
// shared database: this file and everything it imports open no connection (tested), and
// the address is dropped below in case the shell or Bun loaded one.

const HOSTNAME = '127.0.0.1';

if (process.env.NODE_ENV === 'production') exitWith('The local development server must not run in production. Start src/main.ts instead.');

for (const name of Object.keys(process.env)) if (name.startsWith('MONGO')) delete process.env[name];

const repository = fileURLToPath(new URL('../../../', import.meta.url));

const folder = join(repository, '.local');

const envFile = join(repository, '.env.local');

const agentEnv = readAgentEnv(process.env, existsSync(envFile) ? readFileSync(envFile, 'utf8') : undefined);

// Docker is optional here: the CAD compiler runs as a child process.
process.env.CAD_RUNTIME ??= 'process';

const DEMO_AUTH: AgentAuth = { status: async () => ({ mode: 'apiKey', signedIn: true, providerEnabled: true, cliInstalled: true, ready: true }) };

async function createDemo() {

    const { createDemoProvider } = await import('./demo-provider.ts');

    return createDemoProvider();
}

const demo = agentEnv.AGENT_PROVIDER === 'demo';

const account = openLocalAccount(join(folder, 'account.json'));

const database = openLocalDb(join(folder, 'data.json'));

const port = Number(process.env.PORT) || 3005;

await startServer({
    env: {
        PATH: process.env.PATH,
        REQUIRE_AUTH: '1',
        ALLOWED_USERS: account.username + ':' + (await Bun.password.hash(account.password)),
        SESSION_SECRET: account.sessionSecret,
    },
    db: database.db,
    closeDb: database.close,
    root: join(folder, 'experiments'),
    hostname: HOSTNAME,
    port,
    provider: demo ? await createDemo() : createAgentProvider(agentEnv),
    agentAuth: demo ? DEMO_AUTH : createAgentAuth(agentEnv),
    extraSignIn: (auth) => createLocalSignIn({ auth, username: account.username, nodeEnv: process.env.NODE_ENV, hostname: HOSTNAME }),
});

console.log(`Local development mode: data in .local/, design agent "${agentEnv.AGENT_PROVIDER}".`);
