import { resolve } from 'node:path';

import { z } from 'zod';

import { $$harness } from '@repo/harness';

import { createAgentAuth } from './agent-auth.ts';
import { createAgentProvider } from './agent-provider.ts';
import { createApp, createContext } from './index.ts';

const env = z.object({ PORT: z.coerce.number().int().min(1).max(65535).default(3001), EXPERIMENTS_ROOT: z.string().min(1).default('experiments') }).parse(process.env);

const app = createApp(createContext(resolve(env.EXPERIMENTS_ROOT), createAgentProvider(process.env), $$harness.createSandbox(), createAgentAuth(process.env)));

const server = Bun.serve({ hostname: '127.0.0.1', port: env.PORT, fetch: app.fetch, idleTimeout: 0 });

console.log('Engineering server listening on', server.url.href);
