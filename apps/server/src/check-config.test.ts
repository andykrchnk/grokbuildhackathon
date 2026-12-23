import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const railway = JSON.parse(readFileSync(root + 'railway.json', 'utf8')) as { deploy: { preDeployCommand: [string] } };

const hash = Bun.password.hashSync('correct horse battery');

const valid = {
    MONGODB_URI: 'mongodb://127.0.0.1:1',
    MONGODB_DB_NAME: 'app',
    SESSION_SECRET: 's'.repeat(40),
    ALLOWED_USERS: `ana@a.example:${hash};ben+cad@b.example:${hash}`,
    AGENT_PROVIDER: 'claude',
    ANTHROPIC_API_KEY: 'test-key',
};

// Runs the command Railway runs, with these variables only.
function check(env: Record<string, string>) {

    const [command] = railway.deploy.preDeployCommand;

    const [bun, script] = command.split(' ');

    const result = Bun.spawnSync([bun, '--env-file=/dev/null', script], { cwd: root, env: { PATH: process.env.PATH ?? '', ...env } });

    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

describe('the check before a deploy', () => {

    test('exists where Railway looks for it, and accepts valid settings without a database', () => {

        expect(existsSync(root + 'apps/server/scripts/check-config.ts')).toBe(true);
        expect(check(valid)).toEqual({ code: 0, output: 'The server settings are valid.\n' });
    });

    test('stops the deploy when the server would refuse to start, without printing a value', () => {

        const refused = {
            'repeats the username': { ...valid, ALLOWED_USERS: `ana@a.example:${hash};ana@b.example:${hash}` },
            'needs a username': { ...valid, ALLOWED_USERS: `ana smith:${hash}` },
            'ALLOWED_USERS is empty': { ...valid, ALLOWED_USERS: '' },
            SESSION_SECRET: { ...valid, SESSION_SECRET: 'short' },
            MONGODB_URI: { ...valid, MONGODB_URI: '' },
            ANTHROPIC_API_KEY: { ...valid, ANTHROPIC_API_KEY: '' },
            // The tests do not run as root, so no system user can be made.
            'as root': { ...valid, NODE_ENV: 'production', AGENT_PROVIDER: 'grok', GROK_BIN: '/opt/grok/bin/grok', XAI_API_KEY: 'test-key' },
        };

        for (const [reason, env] of Object.entries(refused)) {

            const { code, output } = check(env);

            expect(code).toBe(1);
            expect(output).toContain(reason);
            expect(output).not.toMatch(/argon2|ana|example/);
        }
    });

    test('says why the tools of the operator are off, which stops no deploy', () => {

        const tools = { ...valid, OWNER_TOOLS: 'claude-code' };

        const { code, output } = check(tools);

        expect(code).toBe(0);
        expect(output).toContain('OWNER_TOOLS is off: OWNER_TOOLS_USER is missing');
        expect(output).toContain('The server settings are valid.');
        expect(output).not.toMatch(/argon2|\bana\b|example/);

        const named = { ...tools, OWNER_TOOLS_USER: 'ana', OWNER_TOOLS_HOME: '/data/not-here-yet' };

        // The volume with the home folder is not there yet.
        expect(check(named)).toEqual({
            code: 0,
            output:
                'OWNER_TOOLS names tools for one account: Claude Code. Their home folder is not here yet, so the server checks it when it starts.\n' +
                'The server settings are valid.\n',
        });

        // The tests do not run as root, and neither may such a server offer them.
        const { code: stillValid, output: refused } = check({ ...named, NODE_ENV: 'production' });

        expect(stillValid).toBe(0);
        expect(refused).toContain('OWNER_TOOLS is off: the server does not run as root');
    });
});
