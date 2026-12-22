import { resolve } from 'node:path';

import { createSnapshots } from './snapshots.ts';
import { createAgentAuth } from './agent-auth.ts';
import { createAgentProvider } from './agent-provider.ts';
import { ConfigError, parseServerConfig } from './config.ts';
import { connectDatabase } from './db.ts';
import { exitWith, startServer } from './http.ts';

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

await startServer({
    env: process.env,
    db: database.db,
    closeDb: database.close,
    root,
    snapshots: createSnapshots(database.db, root),
    hostname: process.env.HOST ?? '127.0.0.1',
    port: config.PORT,
    provider: createAgentProvider(process.env),
    agentAuth: createAgentAuth(process.env),
});
