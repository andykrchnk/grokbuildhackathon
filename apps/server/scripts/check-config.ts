// Railway runs this before it stops the running server (preDeployCommand in railway.json).
// The service has a volume, so the old server is gone before the new one starts: settings the
// new one refuses must be found here. It connects to nothing and prints no values.
import { createAgentProvider } from '../src/agent-provider.ts';
import { createAuth } from '../src/auth.ts';
import { parseServerConfig } from '../src/config.ts';

try {

    parseServerConfig(process.env);

    // The Docker image requires sign-in, so a check outside of it does too.
    createAuth({ ...process.env, REQUIRE_AUTH: '1' });
    createAgentProvider(process.env);
    console.log('The server settings are valid.');
} catch (error) {

    console.error('The server would refuse to start: ' + (error instanceof Error ? error.message : 'unknown error'));
    process.exit(1);
}
