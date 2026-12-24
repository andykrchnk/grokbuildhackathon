import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';

import type { RunAs } from '@repo/agent';

import { usernamesIn } from './auth.ts';
import { OWN_TOOLS, USER_TOOLS, type OwnToolId, type UserToolId } from './cli-tools.ts';
import { GROK_UIDS, programSetting, startAs } from './grok-host.ts';
import { createOwnTools, type OwnTools } from './own-tools.ts';
import { optionOf } from './provider-options.ts';

// Whoever hosts TendonAI for themselves may use their own Claude Code, Codex and Antigravity there. The
// subscription behind them is for that one person, so they work for one account and for nobody else.
// With USER_TOOLS every user signs in to Claude Code or Codex with a subscription of their own instead, as to
// Grok Build. That is off by default and meant to be taken out again once an MCP server does its work.
// Whatever is not clear in the settings switches them off, and one line in the log says why.

type Env = Readonly<Record<string, string | undefined>>;

interface OperatorSettings {
    ids: OwnToolId[];
    /** The username of the only account that may use them. */
    owner: string;
    home: string;
}

const read = (env: Env, name: string) => env[name]?.trim() || undefined;

const NAMES = OWN_TOOLS.join(', ');

const namesOf = (ids: readonly OwnToolId[]) => ids.map((id) => optionOf(id).name).join(', ');

/** The tools in the list of a setting. Throws for an entry that is none of them, and names its place, never its value. */
function toolsIn<Id extends OwnToolId>(setting: string, list: string, known: readonly Id[]) {

    const ids = new Set<Id>();

    for (const [index, entry] of list.split(',').entries()) {

        const id = entry.trim().toLowerCase();

        const tool = known.find((name) => name === id);

        if (!tool) throw new Error('entry ' + (index + 1) + ' of ' + setting + ' is not one of ' + known.join(', '));
        ids.add(tool);
    }

    return known.filter((id) => ids.has(id));
}

/** Reads OWNER_TOOLS and OWNER_TOOLS_USER; undefined when the operator wants no tools. Throws with the reason for the log, which names settings and never their values. */
function readSettings(env: Env): OperatorSettings | undefined {

    const list = read(env, 'OWNER_TOOLS');

    if (!list) {

        if (read(env, 'OWNER_TOOLS_USER') || read(env, 'OWNER_TOOLS_HOME')) throw new Error('OWNER_TOOLS is missing. It names the tools: ' + NAMES);

        return undefined;
    }

    const ids = toolsIn('OWNER_TOOLS', list, OWN_TOOLS);

    const users = usernamesIn(env.ALLOWED_USERS ?? '');

    // The name in the settings is one of these, so the tools never belong to an account of Google or GitHub.
    if (!users.length) throw new Error('they belong to one username with a password, and there is none. Set ALLOWED_USERS');

    const wanted = read(env, 'OWNER_TOOLS_USER')?.toLowerCase();

    if (wanted && !users.includes(wanted)) throw new Error('OWNER_TOOLS_USER is not a username in ALLOWED_USERS');

    if (!wanted && users.length > 1) throw new Error('OWNER_TOOLS_USER is missing, and ALLOWED_USERS has more than one name');

    const home = read(env, 'OWNER_TOOLS_HOME') ?? homedir();

    if (!isAbsolute(home)) throw new Error('OWNER_TOOLS_HOME must be an absolute path');

    return { ids, owner: wanted ?? users[0]!, home };
}

/** The tools of USER_TOOLS with the path of the program of each; none when the setting is missing or not clear. */
export function readUserTools(env: Env): ReadonlyMap<UserToolId, string | undefined> {

    const list = read(env, 'USER_TOOLS');

    try {

        return new Map(list ? toolsIn('USER_TOOLS', list, USER_TOOLS).map((id) => [id, read(env, programSetting(id))]) : []);
    } catch (error) {

        console.warn('USER_TOOLS is off: ' + (error instanceof Error ? error.message : 'unknown error') + '.');

        return new Map();
    }
}

/** What only root can do. Tests bring their own. */
const SYSTEM = {
    uid: process.getuid?.(),
    /** Whom a folder belongs to; undefined when there is no such folder. */
    ownerOf: (path: string): Promise<RunAs | undefined> =>
        stat(path).then(
            (info) => (info.isDirectory() ? { uid: info.uid, gid: info.gid } : undefined),
            () => undefined,
        ),
    startAs,
};

// One system user for each build that runs at the same time, see `places` in packages/cad/src/runtime.ts.
const CAD_UIDS = 4;

export interface OperatorToolsOptions {
    /** GROK_UID_BASE. */
    firstUid: number;
    production: boolean;
    /** Before a deploy, the volume with the home folder may not be there yet. */
    homeMayBeMissing?: boolean;
    /** The tools of USER_TOOLS. The operator signs in to them like everybody else. */
    userTools?: readonly UserToolId[];
    system?: typeof SYSTEM;
}

/** The system user the tools run as, which is the one their home belongs to. No `runAs` when the server is that user already. */
async function findUser(home: string, env: Env, { firstUid, production, homeMayBeMissing, system = SYSTEM }: OperatorToolsOptions): Promise<{ runAs?: RunAs; missing?: boolean }> {

    // As the same user a tool could read the settings of the server, and the compiler of everybody's designs the sign-in of the tool.
    if (production && system.uid !== 0) throw new Error('the server does not run as root, so it cannot give these tools a system user of their own');

    const name = read(env, 'OWNER_TOOLS_HOME') ? 'OWNER_TOOLS_HOME' : 'the home folder of this server, which counts without OWNER_TOOLS_HOME,';

    const owner = await system.ownerOf(home);

    if (!owner) {

        if (homeMayBeMissing) return { missing: true };
        throw new Error(name + ' is not a folder');
    }

    const { uid, gid } = owner;

    if (uid === 0) throw new Error(name + ' belongs to root, and these tools never run as root. Set it to the home of the system user who signed them in');

    if (system.uid !== 0) {

        if (uid !== system.uid) throw new Error(name + ' belongs to another system user than this server. Only a server that runs as root can switch to that user');

        return {};
    }

    const compiler = Number(read(env, 'CAD_UID'));

    // Those run what other accounts asked for, and would share the sign-in with it.
    if (compiler && uid >= compiler && uid < compiler + CAD_UIDS)
        throw new Error(name + ' belongs to a system user of the CAD compiler, who runs the designs of everybody. Set CAD_UID and CAD_GID to another number');

    if (uid >= firstUid && uid < firstUid + GROK_UIDS)
        throw new Error(name + ' belongs to a system user that GROK_UID_BASE keeps for the tools of other accounts. Give the folder to another one');

    // A folder can be left in the group of root, which opens files that are none of the business of a tool.
    const user = { uid, gid: gid || uid };

    // `true` stands for the tools: whether they are installed is shown in the app.
    await system.startAs('true', home, user);

    return { runAs: user };
}

/** The operator's own tools on a server others use too, or undefined when they are off. */
export async function openOperatorTools(env: Env, options: OperatorToolsOptions): Promise<OwnTools | undefined> {

    try {

        const settings = readSettings(env);

        if (!settings) return undefined;

        const { owner, home } = settings;

        const everybodys: ReadonlySet<OwnToolId> = new Set(options.userTools);

        const ids = settings.ids.filter((id) => !everybodys.has(id));

        const others = settings.ids.filter((id) => everybodys.has(id));

        if (others.length) console.log('OWNER_TOOLS does not apply to ' + namesOf(others) + ': with USER_TOOLS every user signs in there with an account of their own.');

        if (!ids.length) return undefined;

        const { runAs, missing } = await findUser(home, env, options);

        const names = namesOf(ids) + '.';

        console.log(
            missing
                ? 'OWNER_TOOLS names tools for one account: ' + names + ' Their home folder is not here yet, so the server checks it when it starts.'
                : 'OWNER_TOOLS is on for one account: ' + names,
        );

        // No environment: it holds the settings of the server.
        return createOwnTools({ ids, owner, home, runAs });
    } catch (error) {

        console.warn('OWNER_TOOLS is off: ' + (error instanceof Error ? error.message : 'unknown error') + '.');

        return undefined;
    }
}
