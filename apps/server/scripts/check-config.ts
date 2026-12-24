// Railway runs this before it stops the running server (preDeployCommand in railway.json).
// The service has a volume, so the old server is gone before the new one starts: settings the
// new one refuses must be found here. So must a host on which no design would build: the CAD compiler
// needs system calls that not every host allows. It connects to nothing and prints no values.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgentProvider } from '../src/agent-provider.ts';
import { createAuth } from '../src/auth.ts';
import { checkCadIsolation } from '../src/cad-guard.ts';
import { parseServerConfig } from '../src/config.ts';
import { createServerGrok, shareGrok } from '../src/grok-host.ts';
import { openOperatorTools, readUserTools } from '../src/operator-tools.ts';
import { timeLimit } from '../src/time-limit.ts';

// Railway gives this check 60 seconds. A program that is stopped takes some more to end.
const deadline = timeLimit(45_000);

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
    const userTools = [...readUserTools(process.env).keys()];

    await openOperatorTools(process.env, { firstUid, production, homeMayBeMissing: true, userTools });

    // It writes the reason itself.
    if ((await checkCadIsolation(process.env)) === false) throw new Error('the CAD compiler has to work and be isolated first');

    const executable = process.env.GROK_BIN?.trim();

    // The server will do the same and write the same line. Grok Build works either way, so this stops no deploy and gets only the time that is left.
    if (executable && (await Bun.file(executable).exists()) && process.getuid?.() === 0) await shareGrok({ executable, firstUid }, deadline);

    console.log('The server settings are valid.');
    // A compiler that is still winding down would keep this open until Railway gives up.
    process.exit(0);
} catch (error) {

    console.error('This deployment cannot run: ' + (error instanceof Error ? error.message : 'unknown error'));
    process.exit(1);
}
