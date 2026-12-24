import { dirname, join, resolve } from 'node:path';

import { createSnapshots } from './snapshots.ts';
import { readHostedProvider } from './agent-provider.ts';
import { ConfigError, parseServerConfig } from './config.ts';
import { sentence } from './connection-problems.ts';
import { createServerStore } from './connection-store.ts';
import { connectDatabase } from './db.ts';
import { createServerGrok } from './grok-host.ts';
import { exitWith, startServer } from './http.ts';
import { openOperatorTools, readUserTools } from './operator-tools.ts';

// The production entry point. For development without the shared database see local.ts.

let config;

try {

    config = parseServerConfig(process.env);
} catch (error) {

    if (error instanceof ConfigError) exitWith(error.message + '. See .env.example.');
    throw error;
}

// Driver errors can echo connection details, so only the error class is printed.
const database = await connectDatabase({ uri: config.MONGODB_URI, dbName: config.MONGODB_DB_NAME }).catch((error: unknown) =>
    exitWith(`Could not connect to MongoDB (${error instanceof Error ? error.name : 'unknown error'}). Check MONGODB_URI and MONGODB_DB_NAME.`),
);

const root = resolve(config.EXPERIMENTS_ROOT);

const production = process.env.NODE_ENV === 'production';

const userTools = readUserTools(process.env);

// The log says for each tool whether users can sign in to it, and with which version.
const grok = createServerGrok({
    executable: process.env.GROK_BIN?.trim() || undefined,
    userTools,
    homes: resolve(process.env.GROK_HOMES?.trim() || join(dirname(root), 'grok-homes')),
    firstUid: config.GROK_UID_BASE,
    production,
});

const server = await readHostedProvider(process.env, grok).catch((error: unknown) => exitWith((error instanceof Error ? error.message : 'Invalid AGENT_PROVIDER') + '.'));

// The page tells users only that something is wrong here; how to fix it is for the operator.
void server?.problem?.().then((reason) => {

    if (reason) console.warn([sentence(reason), ...reason.steps].join('\n  '));
});

await startServer({
    env: process.env,
    db: database.db,
    closeDb: database.close,
    root,
    snapshots: createSnapshots(database.db, root),
    hostname: process.env.HOST ?? '127.0.0.1',
    port: config.PORT,
    connections: {
        place: 'server',
        store: createServerStore(database.db, process.env.SESSION_SECRET?.trim() || undefined),
        server,
        grok,
        tools: await openOperatorTools(process.env, { firstUid: config.GROK_UID_BASE, production, userTools: [...userTools.keys()] }),
    },
});
