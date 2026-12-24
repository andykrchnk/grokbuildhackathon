import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { $$claudeCode, type RunAs } from '@repo/agent';

import { openOperatorTools, readUserTools, type OperatorToolsOptions } from './operator-tools.ts';

// Which settings switch on the operator's own tools, and that everything else switches them off.

const USERS = 'ana@a.example:$argon2id$one;ben:$argon2id$two';

const HOME = '/home/operator';

const on = { OWNER_TOOLS: 'claude-code,codex', OWNER_TOOLS_USER: 'ana', OWNER_TOOLS_HOME: HOME, ALLOWED_USERS: USERS };

const lines: string[] = [];

const spies: { mockRestore(): void }[] = [];

beforeEach(() => {

    lines.length = 0;

    for (const method of ['log', 'warn', 'error'] as const) spies.push(spyOn(console, method).mockImplementation((line: unknown) => void lines.push(String(line))));
});

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

/** A server with the given owner of the home folder. `uid`: who the server runs as. */
function open(
    env: Record<string, string | undefined>,
    { uid = 0, owner = { uid: 1234, gid: 1234 }, ...options }: Partial<OperatorToolsOptions> & { uid?: number; owner?: RunAs | null } = {},
) {

    const starts: { command: string; home: string; user?: RunAs }[] = [];

    const system: OperatorToolsOptions['system'] = {
        uid,
        ownerOf: async () => owner ?? undefined,
        async startAs(command, home, user) {

            starts.push({ command, home, user });

            return '';
        },
    };

    return { starts, tools: openOperatorTools(env, { firstUid: 20_000, production: false, system, ...options }) };
}

/** The one line that says why the tools are off. */
async function refusal(...input: Parameters<typeof open>) {

    expect(await open(...input).tools).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith('OWNER_TOOLS is off: ');
    expect(lines[0]).not.toMatch(/argon2|\bana\b|\bben\b|operator|\/home/);

    return lines[0]!;
}

describe('the settings of the operator', () => {

    test('are off without a word when nobody asked for them', async () => {

        expect(await open({ ALLOWED_USERS: USERS }).tools).toBeUndefined();
        expect(await open({ ALLOWED_USERS: USERS, OWNER_TOOLS: '  ' }).tools).toBeUndefined();
        expect(lines).toEqual([]);
    });

    test('switch on the named tools for one account, and the log names no account', async () => {

        const tools = await open(on).tools;

        expect(tools?.offeredTo('ana')).toEqual(['claude-code', 'codex']);
        expect(tools?.offeredTo('ben')).toEqual([]);
        expect(tools?.offeredTo('*')).toEqual([]);
        expect(lines).toEqual(['OWNER_TOOLS is on for one account: Claude Code, Codex.']);
    });

    test('are read whatever their case, order and spaces', async () => {

        const tools = await open({ ...on, OWNER_TOOLS: ' Antigravity , claude-code,claude-code', OWNER_TOOLS_USER: ' ANA ' }).tools;

        expect(tools?.offeredTo('ana')).toEqual(['claude-code', 'antigravity']);
    });

    test('need no user name while only one can sign in', async () => {

        const tools = await open({ ...on, OWNER_TOOLS_USER: undefined, ALLOWED_USERS: 'Ana:$argon2id$one' }).tools;

        expect(tools?.offeredTo('ana')).toHaveLength(2);
    });

    test.each([
        ['an unknown tool', { OWNER_TOOLS: 'claude-code,cursor-secret' }, 'entry 2 of OWNER_TOOLS'],
        ['Grok Build, which everybody signs in to themselves', { OWNER_TOOLS: 'grok-build' }, 'entry 1 of OWNER_TOOLS'],
        ['no tools, but the rest', { OWNER_TOOLS: '' }, 'OWNER_TOOLS is missing'],
        ['nobody who signs in', { ALLOWED_USERS: '' }, 'Set ALLOWED_USERS'],
        ['users that cannot be read', { ALLOWED_USERS: 'ana' }, 'invalid entry at position 1'],
        ['several users and no name', { OWNER_TOOLS_USER: ' ' }, 'OWNER_TOOLS_USER is missing'],
        ['somebody who cannot sign in', { OWNER_TOOLS_USER: 'eve' }, 'OWNER_TOOLS_USER is not a username'],
        ['two names', { OWNER_TOOLS_USER: 'ana,ben' }, 'OWNER_TOOLS_USER is not a username'],
        ['a home without a place', { OWNER_TOOLS_HOME: 'operator' }, 'absolute path'],
    ])('are off with %s', async (_, change, reason) => {

        expect(await refusal({ ...on, ...change })).toContain(reason);
        expect(lines[0]).not.toContain('secret');
    });
});

describe('the home folder of the tools', () => {

    test('decides which system user they run as on a server that is root', async () => {

        const find = spyOn($$claudeCode, 'find').mockResolvedValue({ loginHome: HOME });

        spies.push(find);

        // A folder left in the group of root must not open the files of that group.
        const { tools, starts } = open(on, { owner: { uid: 1234, gid: 0 } });

        await (await tools)!.look('ana', 'claude-code');

        const runAs = { uid: 1234, gid: 1234 };

        expect(starts).toEqual([{ command: 'true', home: HOME, user: runAs }]);
        expect(find.mock.calls[0]![0]).toMatchObject({ env: {}, home: HOME, runAs });
    });

    test('needs no other user when the server is that user itself', async () => {

        const find = spyOn($$claudeCode, 'find').mockResolvedValue({ loginHome: HOME });

        spies.push(find);

        const { tools, starts } = open(on, { uid: 1234 });

        await (await tools)!.look('ana', 'claude-code');
        expect(starts).toEqual([]);
        expect(find.mock.calls[0]![0].runAs).toBeUndefined();
    });

    test('in production needs a server that can give them a user of their own', async () => {

        // As the user of the server they could read its settings, and its compiler their sign-in.
        for (const options of [{ uid: 1234 }, { uid: 1000 }, { uid: 1234, owner: null, homeMayBeMissing: true }]) {

            expect(await refusal(on, { ...options, production: true })).toContain('does not run as root, so it cannot give these tools a system user of their own');
            lines.length = 0;
        }

        expect(await open(on, { production: true }).tools).toBeDefined();
        lines.length = 0;
        expect(await open(on, { uid: 1234 }).tools).toBeDefined();
    });

    test.each([
        ['belongs to root', on, { owner: { uid: 0, gid: 0 } }, 'belongs to root'],
        ['belongs to root while the server does not', on, { owner: { uid: 0, gid: 0 }, uid: 1234 }, 'belongs to root'],
        ['belongs to somebody else', on, { uid: 1000 }, 'another system user'],
        ['belongs to the CAD compiler', { ...on, CAD_UID: '1234' }, {}, 'CAD compiler'],
        ['belongs to another of its users', { ...on, CAD_UID: '1232' }, {}, 'CAD compiler'],
        ['belongs to a user of Grok Build', on, { owner: { uid: 20_003, gid: 20_003 } }, 'GROK_UID_BASE'],
        ['is not there', on, { owner: null }, 'is not a folder'],
        ['is the one of the server, which is root', { ...on, OWNER_TOOLS_HOME: undefined }, { owner: { uid: 0, gid: 0 } }, 'the home folder of this server'],
    ])('switches them off when it %s', async (_, env, options, reason) => {

        expect(await refusal(env, options)).toContain(reason);
    });

    test('switches them off when the system user cannot be changed', async () => {

        const system: OperatorToolsOptions['system'] = {
            uid: 0,
            ownerOf: async () => ({ uid: 1234, gid: 1234 }),
            startAs: () => Promise.reject(new Error('the environment of the server would be readable')),
        };

        expect(await refusal(on, { system })).toContain('would be readable');
    });

    test('may be missing before a deploy, when its volume is not there yet', async () => {

        expect(await open(on, { owner: null, homeMayBeMissing: true }).tools).toBeDefined();
        // Nobody has looked at it, so nothing says that they are on.
        expect(lines).toEqual(['OWNER_TOOLS names tools for one account: Claude Code, Codex. Their home folder is not here yet, so the server checks it when it starts.']);
    });

    test('is looked at for real', async () => {

        const folder = await mkdtemp(join(tmpdir(), 'operator-home-'));

        try {

            const env = { ...on, OWNER_TOOLS_HOME: folder };

            const options = { firstUid: 20_000, production: false };

            expect((await openOperatorTools(env, options))?.offeredTo('ana')).toHaveLength(2);
            expect((await openOperatorTools({ ...env, OWNER_TOOLS_HOME: undefined }, options))?.offeredTo('ana')).toHaveLength(2);
            expect(await openOperatorTools({ ...env, OWNER_TOOLS_HOME: join(folder, 'missing') }, options)).toBeUndefined();
        } finally {

            await rm(folder, { recursive: true, force: true });
        }
    });
});

describe('the tools that every user signs in to', () => {

    test('are off without a word when nobody asked for them', () => {

        for (const env of [{}, { USER_TOOLS: '' }, { USER_TOOLS: '  ' }, { CLAUDE_BIN: '/opt/claude', CODEX_BIN: '/opt/codex' }]) expect(readUserTools(env).size).toBe(0);
        expect(lines).toEqual([]);
    });

    test('are the ones that the setting names, each with its program', () => {

        expect([...readUserTools({ USER_TOOLS: 'claude-code,codex', CLAUDE_BIN: ' /opt/claude ', CODEX_BIN: '/opt/codex' })]).toEqual([
            ['claude-code', '/opt/claude'],
            ['codex', '/opt/codex'],
        ]);
        // Whether there is a program is found out when it is tried.
        expect([...readUserTools({ USER_TOOLS: ' Codex , codex', CODEX_BIN: ' ' })]).toEqual([['codex', undefined]]);
        expect(lines).toEqual([]);
    });

    test('are all off when one entry is unknown, and the log names its place only', () => {

        for (const [list, place] of [
            ['claude-code,secret-value', 2],
            ['antigravity', 1],
            ['codex,claude-code,grok-build', 3],
            ['codex,', 2],
            ['claude code', 1],
        ] as const) {

            lines.length = 0;
            expect(readUserTools({ USER_TOOLS: list, CLAUDE_BIN: '/opt/claude' }).size).toBe(0);
            expect(lines).toEqual(['USER_TOOLS is off: entry ' + place + ' of USER_TOOLS is not one of claude-code, codex.']);
        }
    });

    test('are not the ones of the operator any more, who keeps the others', async () => {

        const env = { ...on, OWNER_TOOLS: 'claude-code,codex,antigravity' };

        const tools = await open(env, { userTools: ['claude-code'] }).tools;

        expect(tools?.offeredTo('ana')).toEqual(['codex', 'antigravity']);
        expect(lines[0]).toBe('OWNER_TOOLS does not apply to Claude Code: with USER_TOOLS every user signs in there with an account of their own.');

        // Nothing is left to start or to look for.
        lines.length = 0;

        const { tools: none, starts } = open(on, { userTools: ['claude-code', 'codex'] });

        expect(await none).toBeUndefined();
        expect(starts).toEqual([]);
        expect(lines).toEqual([expect.stringContaining('does not apply to Claude Code, Codex')]);

        // Where the two settings do not meet, nothing changes.
        lines.length = 0;
        expect((await open(on, { userTools: [] }).tools)?.offeredTo('ana')).toEqual(['claude-code', 'codex']);
        expect(lines.join()).not.toContain('does not apply');
    });
});
