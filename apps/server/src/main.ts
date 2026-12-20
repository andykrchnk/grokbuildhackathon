import { resolve } from 'node:path';

import { $$harness } from '@repo/harness';

import { createSnapshots } from './snapshots.ts';
import { createAgentAuth } from './agent-auth.ts';
import { createAgentProvider } from './agent-provider.ts';
import { ConfigError, parseServerConfig } from './config.ts';
import { connectDatabase } from './db.ts';
import { createApp, createContext } from './index.ts';

function exitWith(message: string): never {

    console.error(message);
    process.exit(1);
}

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

const context = {
    ...createContext(root, createAgentProvider(process.env), $$harness.createSandbox(), createAgentAuth(process.env), createSnapshots(database.db, root)),
    db: database.db,
};

const server = Bun.serve({ hostname: '127.0.0.1', port: config.PORT, fetch: createApp(context).fetch, idleTimeout: 0 });

console.log('Engineering server listening on', server.url.href);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {

    process.once(signal, async () => {

        await server.stop();
        await database.close();
        process.exit(0);
    });
}
