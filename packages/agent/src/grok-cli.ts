import { isAbsolute, join } from 'node:path';

import type { AgentModel, AgentProblem } from '@repo/types';

import { firstWorking, isFile, places, proveConfined, readVersion } from './cli-find.ts';
import { makeFolder, removeFolder } from './cli-folder.ts';
import { capture, give } from './cli-process.ts';
import { status } from './grok-auth.ts';
import { crash, explain, fail, problem, problems, startFailure } from './grok-problems.ts';
import { confined, environment, prepareHome } from './grok-process.ts';

import type { CliSetup, RunAs } from './index.ts';

// The home that README.md and docs/GROK.md suggest for a Grok Build of its own.
const OWN_HOME = '.local/share/grokbuildhackathon';

const MODELS_TIME = 30_000;

export type FindOptions = {
    env: Readonly<Record<string, string | undefined>>;
    home: string;
    /** Folders to search, as in PATH; the PATH of `env` when left out. */
    path?: string;
    systemFolders?: readonly string[];
};

export type CheckOptions = {
    executable: string;
    loginHome: string;
    apiKey?: string;
    /** From `shareRuntime`. */
    runtime?: string;
    runAs?: RunAs;
};

// Other programs are also called grok. Only Grok Build names the commit it was built from.
const MARKS = { problems, version: /^grok (\d+\.\d+\.\d+\S*) \([0-9a-f]{7,}/m };

/** Looks for Grok Build and for the home that holds its sign-in. */
export async function find({ env, home, path = env.PATH, systemFolders }: FindOptions): Promise<{ executable?: string; loginHome: string; problem?: AgentProblem }> {

    const ownHome = join(home, OWN_HOME);

    const chosenHome = env.GROK_LOGIN_HOME?.trim();

    if (chosenHome && !isAbsolute(chosenHome)) return { loginHome: home, problem: problem('cli_broken', { message: fail('wrongHome').message }) };

    const loginHome = chosenHome || ((await status({ loginHome: ownHome })).signedIn ? ownHome : home);

    const chosen = env.GROK_BIN?.trim();

    // A chosen path is an order. Using another Grok Build in silence would hide the typing error.
    if (chosen && !(isAbsolute(chosen) && (await isFile(chosen)))) return { loginHome, problem: problem('cli_missing', { message: fail('wrongPath').message }) };

    const folders = [join(home, '.grok/bin'), join(home, '.local/bin'), join(ownHome, '.local/bin')];

    const found = await firstWorking(chosen ? [chosen] : places('grok', { path, folders, systemFolders }), {
        problem,
        prove: (executable) => readVersion(MARKS, { executable, env: environment(loginHome) }),
    });

    return { loginHome, ...found };
}

function label(id: string) {

    return id
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

const MAX_MODELS = 6;

/** What the CLI lists, its default first. `default` is only a stand-in for signed-out users. */
function readModels(output: string) {

    const ids = [...output.matchAll(/^\s*[*-]\s+([\w.:/@-]+)/gm)].map((match) => match[1] ?? '').filter((id) => id && id !== 'default');

    const preferred = /^Default model:\s*(\S+)/m.exec(output)?.[1];

    return { ids, preferred: ids.find((id) => id === preferred) };
}

// The same model at another effort is not another choice.
function isVariant(id: string, ids: string[]) {

    const base = id.replace(/-(none|minimal|low|medium|high|xhigh|max)$/, '');

    return base !== id && ids.includes(base);
}

/** The models for the switch: the default of the CLI, then the other ones from xAI and Cursor. */
function choice({ ids, preferred }: ReturnType<typeof readModels>): AgentModel[] {

    const others = [...ids.filter((id) => id.startsWith('grok-')), ...ids.filter((id) => id.startsWith('composer-'))].filter((id) => id !== preferred && !isVariant(id, ids));

    return [
        ...(preferred ? [{ id: preferred, label: label(preferred), detail: 'The default of Grok Build', recommended: true }] : []),
        ...others.map((id) => ({ id, label: label(id), detail: id.startsWith('grok-') ? 'Another model from xAI' : 'A coding model from Cursor' })),
    ].slice(0, MAX_MODELS);
}

/** Proves on a server that the CLI starts and could start nothing else. Throws with the reason for the log. */
export async function prove({ executable, loginHome, runAs }: CliSetup, signal?: AbortSignal) {

    await proveConfined(MARKS, { executable, env: environment(loginHome), runAs: confined(runAs, executable) }, signal);
}

/** Asks the CLI for its version, its sign-in and its models. Free of charge. */
export async function inspect({ executable, loginHome, apiKey, runtime, ...options }: Omit<CheckOptions, 'loginHome'> & { loginHome?: string }, signal?: AbortSignal) {

    const runAs = confined(options.runAs, executable);

    if (!isAbsolute(executable)) throw fail('wrongPath');

    if (apiKey === undefined && !(loginHome && isAbsolute(loginHome))) throw fail('wrongHome');

    // The CLI prefers a sign-in to a key, so a key gets an empty home. A run does the same.
    const scratch = apiKey === undefined ? undefined : await makeFolder('grok-home');

    const home = scratch ?? loginHome ?? '';

    try {

        if (runAs && scratch) await give(scratch, runAs);

        if (runAs && !scratch) await prepareHome(home, runAs).catch(() => Promise.reject(fail('wrongHome')));

        const version = await readVersion(MARKS, { executable, env: environment(home), runAs }, signal);

        const { exit, output, diagnosis, late } = await capture({ executable, args: ['models'], env: environment(home, { apiKey, runtime }), runAs }, MODELS_TIME, signal);

        if (late) throw fail('slowStart');

        const failure = startFailure({ exit, diagnosis, heard: output !== '', switched: Boolean(runAs) });

        if (failure) throw failure;

        const signedOut = /not (authenticated|signed in|logged in)/i.test(output + diagnosis);

        if (exit.code !== 0 && !signedOut) throw explain(output + diagnosis, { apiKey }) ?? crash(exit);

        // An unknown greeting of a later version leaves the answer to the sign-in file.
        const signedIn = !signedOut && (/logged in with|XAI_API_KEY/i.test(output) || scratch !== undefined || (await status({ loginHome: home })).signedIn);

        const models = readModels(output);

        return { version, signedIn, models: signedIn ? choice(models) : [], ids: models.ids };
    } finally {

        if (scratch) await removeFolder(scratch);
    }
}

export async function check(options: CheckOptions, signal?: AbortSignal): Promise<{ version: string; signedIn: boolean; models: AgentModel[] }> {

    const { version, signedIn, models } = await inspect(options, signal);

    return { version, signedIn, models };
}
