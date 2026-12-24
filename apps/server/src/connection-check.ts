import { $$claude, $$grok, $$openai, AgentError, type AgentProvider, type CliSetup } from '@repo/agent';
import type { AgentModel, AgentProblem, CliId, ConnectionInput, ProviderId } from '@repo/types';

import { listClaudeModels } from './claude-models.ts';
import { isCli, sortTools, TOOLS, type HomeToolId, type OwnToolId } from './cli-tools.ts';
import { explain, forUser, NOT_OFFERED, onServer, problem } from './connection-problems.ts';
import { hideAccount } from './private-account.ts';
import { APIS, isApi, offerModels, optionOf, type Option } from './provider-options.ts';

import type { ConnectionRecord } from './connection-store.ts';
import type { FindOptions, GrokHost } from './grok-host.ts';
import type { OwnTools } from './own-tools.ts';

// Turns what a user entered into a provider: finds out what it can use, makes it and proves it.

/** A server whose address the user typed. */
const CUSTOM = { name: 'Your model server', isOwnServer: true } as const;

/** More models than this do not fit the switch next to the message. */
const MAX_SWITCH = 20;

/** An entry that cannot be used, with words for the user. */
export class Refusal extends Error {
    readonly problem: AgentProblem;

    constructor(reason: AgentProblem) {

        super(reason.title);
        this.problem = reason;
    }
}

export interface Examined {
    record: ConnectionRecord;
    /** Everything the user can choose from. */
    models: AgentModel[];
    setup?: CliSetup;
}

/** An address reduced to what an API needs, or undefined when it cannot be one. */
function plainAddress(address: string) {

    const url = new URL(address);

    // A name or password in the address would be shown again with it.
    if (url.username || url.password || url.search || url.hash) return undefined;

    const path = url.pathname.replace(/\/+$/, '');

    // Ollama and LM Studio print their address without the part the API lives under.
    return url.origin + (path || '/v1');
}

function suggestModel(models: readonly AgentModel[], before?: string) {

    return models.find((model) => model.id === before) ?? models.find((model) => model.recommended) ?? models[0];
}

/** The model an entry runs on. A name the provider does not list is refused before it costs a request. */
function pick(models: readonly AgentModel[], wanted: string | undefined, before: string | undefined) {

    const chosen = wanted ? models.find((model) => model.id === wanted) : suggestModel(models, before);

    if (!chosen)
        throw new Refusal(
            problem('model_unavailable', wanted ? 'Your account cannot use ' + wanted + '. Choose another model.' : 'Your account has no model that fits this work.'),
        );

    return chosen.id;
}

/** What the model switch offers for a connection: the chosen model, then the others known to fit. */
function switchModels(models: readonly AgentModel[], chosen: string | undefined, known: readonly AgentModel[] = models) {

    return [...models.filter((model) => model.id === chosen), ...models.filter((model) => model.id !== chosen && known.includes(model))].slice(0, MAX_SWITCH);
}

export interface CheckOptions {
    place: 'computer' | 'server';
    /** What a user can choose from. */
    offeredTo(owner: string): readonly Option[];
    grok: GrokHost;
    /** Claude Code, Codex and Antigravity of the person who runs TendonAI; absent where there are none. One that `grok.userTools` names belongs to everybody instead. */
    tools?: OwnTools;
    demo?: () => AgentProvider;
    grokEffort?: 'low' | 'medium' | 'high' | 'xhigh';
    fetch?: typeof globalThis.fetch;
}

/** How long an answer of a tool counts for a run. A tool that was replaced has to prove itself again at once, and one that was signed out since then says so itself. */
const TRUSTED_MS = 60_000;

export function createChecker({ place, offeredTo, grok, tools, demo, grokEffort = 'low', fetch }: CheckOptions) {

    const { ownTool, userTool, homeTool } = sortTools(grok.userTools?.ids);

    /** Terminal commands and paths are of use only to the person at this computer. */
    function here(reason: AgentProblem): AgentProblem {

        return place === 'computer' ? reason : { ...reason, steps: [] };
    }

    function describe(error: unknown, { id, key, setup }: { id: ProviderId; key?: string; setup?: CliSetup }) {

        if (error instanceof Refusal) return error.problem;

        const reason = explain(error, { option: optionOf(id), key, setup: place === 'computer' ? setup : undefined });

        const [own, hosted] = [ownTool(id), userTool(id)];

        if (hosted) return forUser(hosted, reason);

        // The tools of the operator are offered to the operator alone, who can use a terminal of the server.
        return own && place === 'server' ? onServer(own, reason) : here(reason);
    }

    function notSignedIn(id: HomeToolId, setup: CliSetup): AgentProblem {

        return place === 'computer'
            ? TOOLS[id].problem('not_signed_in', setup)
            : problem(
                  'not_signed_in',
                  // The page of Codex warns of codes from websites, so everybody has to know what theirs is for.
                  (id === 'grok-build' ? 'Sign in once with your own account. ' : 'Sign in with a personal account of your own. ') +
                      (id === 'codex' ? 'That signs in Codex on this server, not on your computer.' : 'The page opens in a new tab.'),
                  { title: 'Sign in to ' + optionOf(id).name },
              );
    }

    /** Whether a user is signed in to a tool, from the files in their home. The page asks often, so nothing is started. */
    async function isSignedIn(id: HomeToolId, setup: CliSetup) {

        return id === 'grok-build' ? (await $$grok.status(setup)).signedIn : ((await TOOLS[id].isStored?.(setup)) ?? false);
    }

    /** One of the person's own tools, which works at this moment. */
    async function askOwnTool(owner: string, id: OwnToolId, maxAgeMs: number) {

        const { setup, models, problem: reason } = (await tools?.look(owner, id, { maxAgeMs })) ?? { models: [] };

        if (!setup || reason) throw new Refusal(reason ?? NOT_OFFERED);

        return { setup, models };
    }

    /** A tool of a user as `grok` finds it, or the reason why there is none. */
    async function findHome(owner: string, options: FindOptions): Promise<CliSetup> {

        const found = await grok.find(owner, options);

        if ('problem' in found) throw new Refusal(here(found.problem));

        return found;
    }

    /** The tool of a user, ready for a run. */
    async function findTool(owner: string, id: CliId): Promise<CliSetup> {

        const [own, tool] = [ownTool(id), homeTool(id)];

        if (own) return (await askOwnTool(owner, own, TRUSTED_MS)).setup;

        // Folders take space on a server, so only a sign-in makes one. Where users cannot share a CLI that unpacks itself, each folder gets its own of about 350 MB.
        if (tool && place === 'server') {

            const setup = await findHome(owner, { tool });

            if (!(await isSignedIn(tool, setup))) throw new Refusal(notSignedIn(tool, setup));
        }

        return findHome(owner, { tool, prepare: true });
    }

    function create({ provider, apiKey, baseUrl, model, models, quickModel }: ConnectionRecord, setup?: CliSetup): AgentProvider {

        if (provider === 'grok-build' && setup) return $$grok.create({ ...setup, model, models, effort: grokEffort });

        if (isCli(provider) && setup) return hideAccount(TOOLS[provider].create({ ...setup, model, models }));

        if (provider === 'demo' && demo) return demo();

        if (provider === 'anthropic' && apiKey) return $$claude.create({ apiKey, model, fetch });

        if (provider === 'custom' && baseUrl && model) return $$openai.create({ ...CUSTOM, baseUrl, apiKey, wire: 'chat', model, models, fetch });

        if (isApi(provider) && model) {

            const { name, baseUrl, wire, effort } = APIS[provider];

            return $$openai.create({ name, baseUrl, wire, effort, apiKey, model, models, quickModel, fetch });
        }

        throw new AgentError('The stored connection is not complete. Connect your provider again.', 'not_connected');
    }

    /** Asks a tool what it can do right now. Free of charge. */
    async function askTool(owner: string, id: CliId, signal: AbortSignal) {

        const [own, tool] = [ownTool(id), homeTool(id)];

        if (own) return askOwnTool(owner, own, 0);

        if (!tool) throw new Refusal(NOT_OFFERED);

        const setup = await findTool(owner, tool);

        const { signedIn, models } = await TOOLS[tool].check(setup, signal);

        if (!signedIn) throw new Refusal(notSignedIn(tool, setup));

        return { setup, models };
    }

    async function examineTool(owner: string, id: CliId, input: ConnectionInput, before: ConnectionRecord | undefined, signal: AbortSignal): Promise<Examined> {

        const { setup, models } = await askTool(owner, id, signal);

        // Without a list the tool still has a default of its own.
        const chosen = models.length || input.model ? pick(models, input.model, before?.model) : undefined;

        return { record: { provider: id, model: chosen, models: switchModels(models, chosen) }, models, setup };
    }

    async function examineCustom(input: ConnectionInput, before: ConnectionRecord | undefined, signal: AbortSignal): Promise<Examined> {

        const address = input.baseUrl ?? before?.baseUrl;

        const baseUrl = address && plainAddress(address);

        if (!baseUrl) throw new Refusal(problem('unreachable', 'Enter an address such as http://localhost:11434/v1.', { title: 'This address cannot be used' }));

        // A stored key goes only where it was meant to go, never to a new address.
        const apiKey = input.apiKey ?? (before?.baseUrl === baseUrl ? before.apiKey : undefined);

        // Some servers answer requests but have no list. The name of the model then has to be typed.
        const ids = await $$openai.listModels({ ...CUSTOM, baseUrl, apiKey, fetch, signal }).catch((error: unknown) => {

            // Others have one that is broken.
            if (error instanceof AgentError && (error.code === 'model_unavailable' || error.code === 'provider_failed')) return [];
            throw error;
        });

        const models = offerModels(ids);

        // Such a server may be able to load more than it lists, so a typed name is simply tried.
        const chosen = input.model ?? suggestModel(models, before?.model)?.id;

        return { record: { provider: 'custom', apiKey, baseUrl, model: chosen, models: switchModels(models, chosen) }, models };
    }

    /** Finds out which models an entry can use. Free of charge, changes nothing. */
    async function examine(owner: string, input: ConnectionInput, stored: ConnectionRecord | undefined, signal: AbortSignal): Promise<Examined> {

        const id = input.provider;

        const option = offeredTo(owner).find((entry) => entry.id === id);

        if (!option) throw new Refusal(NOT_OFFERED);

        const before = stored?.provider === id ? stored : undefined;

        if (id === 'demo') return { record: { provider: id }, models: [] };

        if (isCli(id)) return examineTool(owner, id, input, before, signal);

        if (id === 'custom') return examineCustom(input, before, signal);

        const apiKey = input.apiKey ?? before?.apiKey;

        if (!apiKey) throw new Refusal(problem('key_missing', 'Enter your API key for ' + option.name + '.', { docsUrl: option.keyUrl }));

        if (id === 'anthropic') {

            const models = await listClaudeModels({ apiKey, fetch, signal });

            return { record: { provider: id, apiKey, model: pick(models, input.model, before?.model) }, models };
        }

        if (!isApi(id)) throw new Refusal(NOT_OFFERED);

        const api = APIS[id];

        const ids = await $$openai.listModels({ name: api.name, baseUrl: api.baseUrl, apiKey, fetch, signal });

        const models = offerModels(ids, api);

        const chosen = pick(models, input.model, before?.model);

        const quickModel = api.quickModel && ids.includes(api.quickModel) ? api.quickModel : undefined;

        return { record: { provider: id, apiKey, model: chosen, models: switchModels(models, chosen, api.models), quickModel }, models };
    }

    return { ownTool, userTool, homeTool, here, describe, notSignedIn, isSignedIn, findHome, findTool, create, examine };
}
