// Railway runs this before it stops the running server (preDeployCommand in railway.json).
// The service has a volume, so the old server is gone before the new one starts: settings the
// new one refuses must be found here. It connects to nothing and prints no values.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgentProvider } from '../src/agent-provider.ts';
import { createAuth } from '../src/auth.ts';
import { parseServerConfig } from '../src/config.ts';
import { createServerGrok } from '../src/grok-host.ts';
import { openOperatorTools } from '../src/operator-tools.ts';

try {

    const { GROK_UID_BASE: firstUid } = parseServerConfig(process.env);

    const production = process.env.NODE_ENV === 'production';

    // The Docker image requires sign-in, so a check outside of it does too.
    const auth = createAuth({ ...process.env, REQUIRE_AUTH: '1' });

    for (const way of auth?.ways() ?? []) console.log(way);

    createAgentProvider(process.env);

    // The server gives Grok Build a system user of its own or does not start. The volume with the sign-in is not here yet.
    if (process.env.AGENT_PROVIDER === 'grok') {

        const homes = await mkdtemp(join(tmpdir(), 'grok-check-'));

        try {

            await createServerGrok({ executable: process.env.GROK_BIN?.trim(), homes, firstUid, production }).operatorUser();
        } finally {

            await rm(homes, { recursive: true, force: true });
        }
    }

    // Unclear settings only switch these tools off, so they stop no deploy. The line that says why is the one of the server.
    await openOperatorTools(process.env, { firstUid, production, homeMayBeMissing: true });

    console.log('The server settings are valid.');
} catch (error) {

    console.error('The server would refuse to start: ' + (error instanceof Error ? error.message : 'unknown error'));
    process.exit(1);
}
