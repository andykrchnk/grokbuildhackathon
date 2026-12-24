import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type { AgentModel } from '@repo/types';

import { confine } from './cli-barrier.ts';
import { firstWorking, places, proveConfined, readVersion, type Marks } from './cli-find.ts';
import { defineLogin, readStored, type LoginSteps } from './cli-login.ts';
import { capture, cleanEnvironment, withLoopback, type Exit } from './cli-process.ts';
import { createRunner, type CliEvent, type Job, type Reader, type Start, type Talker } from './cli-run.ts';
import { leadWith } from './files.ts';

import type { CliProblems } from './cli-problems.ts';
import type { CliFindOptions, CliRunOptions, CliSetup, CliTool } from './index.ts';

// The question can wait for the network, because a tool may renew its sign-in for the answer.
const SIGN_IN_TIME = 30_000;

/** What a tool answered to a short command. It can name the account, so it is only searched and never passed on. */
export type Answer = { exit: Exit; output: string; diagnosis: string };

type Launched = Omit<Start, 'env'> & Partial<Pick<Start, 'env'>>;

/**
 * What is special about one tool. To add a tool, write its `$$name = defineTool({...})` and export it in index.ts.
 * Everything that touches the computer is shared: finding and starting the program, limits, cancelling and errors.
 */
export type CliDefinition = Marks & {
    problems: CliProblems;
    /** Folders below the home in which its installers put it. */
    folders: readonly string[];
    /** Variables of the user that only say where the tool keeps its own files. Never one with a key or a token. */
    keep?: readonly string[];
    /** Variables that switch off what a design run must not have. */
    set?: Readonly<Record<string, string>>;
    /** The free question whether the tool is signed in. `read` returns nothing for an answer it does not know. */
    signIn: { args: readonly string[]; read(answer: Answer): boolean | undefined };
    /** How a user of a server signs in through the app. Without it, only a terminal can do that. `holds`: whether this is what the file with the sign-in says then. */
    login?: LoginSteps & {
        file: string;
        holds(content: CliEvent): boolean;
        /** Whether it is the account of a person. An organization can send its members settings that start programs. */
        isPersonal(content: CliEvent): boolean;
    };
    /** Programs next to its own that it does not work without. On a server for everybody it can start these and nothing else. */
    helpers?: readonly string[];
    /** What the model switch offers, the default first. */
    models: readonly AgentModel[];
    /** The model of a run without a choice; left out, the tool decides. */
    model?: string;
    /** The longest silence of a run, for a tool that says nothing while the model thinks or writes. */
    idleMs?: number;
    /** How to start a run. `env` adds to the clean environment and must not hold a key or a token. */
    launch(job: Job & Pick<CliRunOptions, 'effort' | 'hosted'>): Launched | Promise<Launched>;
    reader(job: Job): Reader;
    /**
     * Leads the conversation of a run that has tools of the host. Leave it out for a tool that cannot
     * be given an MCP server for one run, or cannot be kept away from every other one.
     */
    talker?(job: Job, send: (message: object) => void): Talker;
    /** How the model calls a tool of the host. */
    toolName?(name: string): string;
};

/** Makes a tool out of what is special about it. */
export function defineTool(definition: CliDefinition): CliTool {

    const { problems, folders, keep, set, signIn, login: steps, models: ownModels } = definition;

    const { names, fail, problem, explain, startFailure, crash } = problems;

    /** Strangers can bring the settings of an organization along, so for them the kernel holds the tool as well. */
    const userOf = ({ executable, runAs, hosted }: CliSetup) => (runAs && hosted ? confine(runAs, executable, definition.helpers) : runAs);

    const surroundings = ({ executable, loginHome, env, runAs, hosted }: CliSetup) => cleanEnvironment({ executable, home: loginHome, env, keep, set, runAs, hosted });

    function confirm({ executable, loginHome }: CliSetup) {

        if (!isAbsolute(executable)) throw fail('missing');

        if (!isAbsolute(loginHome)) throw fail('wrongHome');
    }

    // A tool would take a home that does not exist for one without a sign-in.
    async function enter({ loginHome }: CliSetup) {

        const home = await stat(loginHome).catch(() => undefined);

        if (!home?.isDirectory()) throw fail('wrongHome');
    }

    async function find({ env, home, path = env.PATH, systemFolders, runAs }: CliFindOptions) {

        const files = places(names.command, { path, folders: folders.map((folder) => join(home, folder)), systemFolders });

        const found = await firstWorking(files, {
            problem: (code, details) => problem(code, { ...details, loginHome: home }),
            prove: (executable) => readVersion(definition, { executable, env: surroundings({ executable, loginHome: home, env, runAs }), runAs }),
        });

        return { loginHome: home, ...found };
    }

    async function inspect(setup: CliSetup, signal?: AbortSignal) {

        confirm(setup);
        await enter(setup);

        await refuseOrganization(setup);

        const { executable } = setup;

        const [env, runAs] = [surroundings(setup), userOf(setup)];

        // First of all, because a version that does not know the question could take it for a prompt and answer it for money.
        const version = await readVersion(definition, { executable, env, runAs }, signal);

        const { exit, output, diagnosis, late } = await capture({ executable, args: signIn.args, env, runAs }, SIGN_IN_TIME, signal);

        if (late) throw fail('slowStart');

        const failure = startFailure({ exit, diagnosis, heard: output !== '', switched: Boolean(runAs) });

        if (failure) throw failure;

        const signedIn = signIn.read({ exit, output, diagnosis });

        if (signedIn === undefined) throw explain(output + diagnosis) ?? (exit.code === 0 ? fail('unreadable') : crash(exit));

        return { version, signedIn };
    }

    async function check(setup: CliSetup, signal?: AbortSignal) {

        const { version, signedIn } = await inspect(setup, signal);

        return { version, signedIn, models: signedIn ? [...ownModels] : [] };
    }

    async function status(setup: CliSetup, signal?: AbortSignal) {

        return { signedIn: (await inspect(setup, signal)).signedIn };
    }

    function create({ model = definition.model, effort, models, timeoutMs, idleMs = definition.idleMs, leaveMs, connectMs, ...setup }: CliRunOptions) {

        confirm(setup);

        const runner = createRunner({
            executable: setup.executable,
            problems,
            model,
            runAs: userOf(setup),
            timeoutMs,
            idleMs,
            leaveMs,
            connectMs,
            explain: (text, chosen) => explain(text, { model: chosen }),
            reader: definition.reader,
            talker: definition.talker,
            toolName: definition.toolName,
            async launch(job) {

                await enter(setup);
                await refuseOrganization(setup);

                // A sign-in that cannot be read here could be anybody's.
                if (setup.hosted && steps && !(await isStored(setup))) throw fail('signedOut');

                const { env, ...launched } = await definition.launch({ ...job, effort, hosted: setup.hosted });

                const whole = { ...surroundings(setup), ...env };

                return { ...launched, env: job.bridge ? withLoopback(whole) : whole };
            },
        });

        /** Free of charge: a real request would start a whole agent session. */
        async function probe(signal?: AbortSignal) {

            if (!(await inspect(setup, signal)).signedIn) throw fail('signedOut');
        }

        return { hostTools: definition.talker !== undefined, ownProcess: true, models: models ?? (model ? leadWith(model, ownModels) : ownModels), ...runner, probe };
    }

    /** What the home of the setup says about the sign-in: none, one that may be used, or one of an organization on a server for everybody. */
    async function lookAtSignIn({ loginHome, hosted }: Pick<CliSetup, 'loginHome' | 'hosted'>): Promise<'none' | 'usable' | 'organization'> {

        const content = steps && (await readStored(loginHome, steps.folder, steps.file));

        if (!steps || typeof content !== 'object' || content === null || !steps.holds(content as CliEvent)) return 'none';

        return hosted && !steps.isPersonal(content as CliEvent) ? 'organization' : 'usable';
    }

    /** An account can also join an organization after it signed in, so this is asked before every start. */
    async function refuseOrganization(setup: CliSetup) {

        if (setup.hosted && (await lookAtSignIn(setup)) === 'organization') throw fail('organization');
    }

    const isStored = async (setup: Pick<CliSetup, 'loginHome' | 'hosted'>) => (await lookAtSignIn(setup)) === 'usable';

    /** The sign-in through the app. It looks for the file in the home of the setup, so it is for a home that only the app uses. */
    function connect(page: NonNullable<typeof steps>): Pick<CliTool, 'login' | 'isStored'> {

        const begin = defineLogin(problems, page);

        async function login(setup: CliSetup) {

            confirm(setup);

            const { executable, loginHome } = setup;

            return begin({
                executable,
                loginHome,
                runAs: userOf(setup),
                env: surroundings(setup),
                async isStored() {

                    await refuseOrganization(setup);

                    return isStored(setup);
                },
            });
        }

        return { login, isStored };
    }

    async function prove(setup: CliSetup, signal?: AbortSignal) {

        await proveConfined(definition, { executable: setup.executable, env: surroundings(setup), runAs: userOf(setup) }, signal);
    }

    return { find, check, status, problem, create, prove, ...(steps && connect(steps)) };
}
