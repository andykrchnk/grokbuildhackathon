import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import * as cli from './cli-fixture.ts';

const { events, say } = cli;

export { alive, events, failure, say } from './cli-fixture.ts';

// Small stand-ins for the Grok Build CLI. They repeat what version 2.0.21 really wrote.

export const VERSION = 'grok 2.0.21 (87734434fd21, public 1.0.112) [unified]';

export const SIGNED_IN = `You are logged in with cursor.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - auto
  - grok-4.6
  - grok-4.6-high
  - claude-opus-5
  - composer-2.5
  - composer-2.5-fast
  - gpt-5.5
  - grok-4.5
  - grok-4.4
  - grok-4.3`;

export const SIGNED_OUT = `You are not authenticated.

Default model: default

Available models:
  * default (default)`;

export const UNKNOWN_FLAG = `error: unexpected argument '--no-plan' found

Usage: grok [OPTIONS] [PROMPT]... [COMMAND]

For more information, try '--help'.`;

export const END = { type: 'end', stopReason: 'end_turn', sessionId: 's' };

type Script = {
    version?: string;
    models?: string;
    login?: string;
    /** A run, which is everything that is not one of the commands above. */
    run?: string;
};

export function script({ version = say(VERSION), models = say(SIGNED_IN), login = 'exit 1\n', run = events(END) }: Script = {}) {

    return `#!/bin/sh\ncase "$1" in\n--version)\n${version};;\nmodels)\n${models};;\nlogin)\n${login};;\n*)\n${run};;\nesac\n`;
}

/** A temporary folder that stands for the computer of a user of Grok Build. */
export async function computer() {

    const machine = await cli.computer();

    return Object.assign(machine, {
        async signIn(home = '') {

            const folder = join(machine.root, home, '.grok');

            await mkdir(folder, { recursive: true });
            await writeFile(join(folder, 'auth.json'), JSON.stringify({ 'cursor::session': { refresh_token: 'refresh-secret', key: 'key-secret' } }), { mode: 0o600 });
        },
    });
}
