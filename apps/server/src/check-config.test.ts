import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));

type RailwayProject = { resources: { address: string; deploy?: { preDeployCommand?: string[] } }[] };

const railway = (await import(root + '.railway/railway.ts')) as { default: (context: object) => RailwayProject | Promise<RailwayProject> };

const web = (await railway.default({})).resources.find((resource) => resource.address === 'service.web');

const hash = Bun.password.hashSync('correct horse battery');

const valid = {
    MONGODB_URI: 'mongodb://127.0.0.1:1',
    MONGODB_DB_NAME: 'app',
    SESSION_SECRET: 's'.repeat(40),
    ALLOWED_USERS: `ana@a.example:${hash};ben+cad@b.example:${hash}`,
    AGENT_PROVIDER: 'claude',
    ANTHROPIC_API_KEY: 'test-key',
};

const google = { GOOGLE_CLIENT_ID: 'id-value', GOOGLE_CLIENT_SECRET: 'secret-value', PUBLIC_URL: 'https://address-value.example' };

const PASSWORDS = 'Sign-in with a username and password is on.\n';

// Runs the command Railway runs, with these variables only.
function check(env: Record<string, string>) {

    const [command = ''] = web?.deploy?.preDeployCommand ?? [];

    const [bun, script] = command.split(' ');

    const result = Bun.spawnSync([bun, '--env-file=/dev/null', script], { cwd: root, env: { PATH: process.env.PATH ?? '', ...env } });

    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

describe('the check before a deploy', () => {

    test('exists where Railway looks for it, and accepts valid settings without a database', () => {

        expect(existsSync(root + 'apps/server/scripts/check-config.ts')).toBe(true);
        expect(check(valid)).toEqual({ code: 0, output: PASSWORDS + 'The server settings are valid.\n' });

        // The image names a CLI that it does not always have. Without one, only this way to connect an AI is missing.
        expect(check({ ...valid, GROK_BIN: '/not/installed/grok' })).toEqual({ code: 0, output: PASSWORDS + 'The server settings are valid.\n' });
    });

    test('stops the deploy when the server would refuse to start, without printing a value', () => {

        const refused = {
            'repeats the username': { ...valid, ALLOWED_USERS: `ana@a.example:${hash};ana@b.example:${hash}` },
            'needs a username': { ...valid, ALLOWED_USERS: `ana smith:${hash}` },
            'ALLOWED_USERS is empty': { ...valid, ALLOWED_USERS: '' },
            'GOOGLE_CLIENT_SECRET is missing': { ...valid, ...google, GOOGLE_CLIENT_SECRET: '' },
            'PUBLIC_URL is missing': { ...valid, ...google, PUBLIC_URL: '' },
            'PUBLIC_URL must start with https': { ...valid, ...google, PUBLIC_URL: 'http://address-value.example', NODE_ENV: 'production' },
            ADMIN_GITHUB_IDS: { ...valid, ADMIN_GITHUB_IDS: 'name-value' },
            MAX_ACCOUNTS: { ...valid, MAX_ACCOUNTS: 'max-value' },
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
            expect(output).not.toMatch(/argon2|\bana\b|a\.example|-value/);
        }
    });

    // The tests do not run as root, so the compiler cannot get a system user of its own.
    test('stops the deploy when no design could be built safely on this host', () => {

        const { code, output } = check({ ...valid, NODE_ENV: 'production', CAD_RUNTIME: 'process' });

        expect(code).toBe(1);
        expect(output).toContain('The CAD compiler is not isolated');
        expect(output).toContain('only a server that runs as root');
        expect(output).not.toContain('The server settings are valid.');
    });

    test('accepts a service alone or beside passwords, and says which ways are on', () => {

        const { ALLOWED_USERS: _, ...open } = valid;

        expect(check({ ...open, ...google })).toEqual({ code: 0, output: 'Sign-in with Google is on.\nThe server settings are valid.\n' });
        expect(check({ ...valid, ...google, PUBLIC_URL: '', RAILWAY_PUBLIC_DOMAIN: 'app.up.railway.example', NODE_ENV: 'production' })).toEqual({
            code: 0,
            output: PASSWORDS + 'Sign-in with Google is on.\nThe server settings are valid.\n',
        });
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
                PASSWORDS +
                'OWNER_TOOLS names tools for one account: Claude Code. Their home folder is not here yet, so the server checks it when it starts.\n' +
                'The server settings are valid.\n',
        });

        // The tests do not run as root, and neither may such a server offer them.
        const { code: stillValid, output: refused } = check({ ...named, NODE_ENV: 'production' });

        expect(stillValid).toBe(0);
        expect(refused).toContain('OWNER_TOOLS is off: the server does not run as root');
    });

    test('says why the tools of every user are off, which stops no deploy either', () => {

        expect(check({ ...valid, USER_TOOLS: 'claude-code,secret-value' })).toEqual({
            code: 0,
            output: PASSWORDS + 'The server settings are valid.\nUSER_TOOLS is off: entry 2 of USER_TOOLS is not one of claude-code, codex.\n',
        });

        // The image may come without the programs. The server says so when it starts.
        expect(check({ ...valid, USER_TOOLS: 'claude-code,codex' })).toEqual({ code: 0, output: PASSWORDS + 'The server settings are valid.\n' });

        const { code, output } = check({ ...valid, USER_TOOLS: 'claude-code', OWNER_TOOLS: 'claude-code', OWNER_TOOLS_USER: 'ana' });

        expect(code).toBe(0);
        expect(output).toContain('OWNER_TOOLS does not apply to Claude Code');
        expect(output).not.toMatch(/OWNER_TOOLS is off|argon2|\bana\b/);
    });
});
