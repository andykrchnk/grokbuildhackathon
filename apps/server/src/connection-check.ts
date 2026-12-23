import { $$claude, $$grok, $$openai, AgentError, type AgentProvider } from '@repo/agent';
import type { AgentModel, AgentProblem, ConnectionInput, ProviderId } from '@repo/types';

import { listClaudeModels } from './claude-models.ts';
import { explain, problem } from './connection-problems.ts';
import { APIS, isApi, offerModels, optionOf, type Option } from './provider-options.ts';

import type { ConnectionRecord } from './connection-store.ts';
import type { GrokHost, GrokSetup } from './grok-host.ts';

// Turns what a user entered into a provider: finds out what it can use, makes it and proves it.

/** What messages call a server whose address the user typed. */
const CUSTOM = 'Your model server';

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
    setup?: GrokSetup;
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
    offered: readonly Option[];
    grok: GrokHost;
    demo?: () => AgentProvider;
    grokEffort?: 'low' | 'medium' | 'high' | 'xhigh';
    fetch?: typeof globalThis.fetch;
}

export function createChecker({ place, offered, grok, demo, grokEffort = 'low', fetch }: CheckOptions) {

    /** Terminal commands and paths are of use only to the person at this computer. */
    function here(reason: AgentProblem): AgentProblem {

        return place === 'computer' ? reason : { ...reason, steps: [] };
    }

    function describe(error: unknown, { id, key, setup }: { id: ProviderId; key?: string; setup?: GrokSetup }) {

        if (error instanceof Refusal) return error.problem;

        return here(explain(error, { option: optionOf(id), key, setup: place === 'computer' ? setup : undefined }));
    }

    function notSignedIn(setup: GrokSetup): AgentProblem {

        return place === 'computer'
            ? $$grok.problem('not_signed_in', setup)
            : problem('not_signed_in', 'Sign in once with your own account. The page opens in a new tab.', { title: 'Sign in to Grok Build' });
    }

    /** The CLI of a user, ready for a run or a sign-in. */
    async function findGrok(owner: string) {

        const found = await grok.find(owner, { prepare: true });

        if ('problem' in found) throw new Refusal(here(found.problem));

        return found;
    }

    function create({ provider, apiKey, baseUrl, model, models, quickModel }: ConnectionRecord, setup?: GrokSetup): AgentProvider {

        if (provider === 'grok-build' && setup) return $$grok.create({ ...setup, model, models, effort: grokEffort });

        if (provider === 'demo' && demo) return demo();

        if (provider === 'anthropic' && apiKey) return $$claude.create({ apiKey, model, fetch });

        if (provider === 'custom' && baseUrl && model) return $$openai.create({ name: CUSTOM, baseUrl, apiKey, wire: 'chat', model, models, fetch });

        if (isApi(provider) && model) {

            const { name, baseUrl, wire, effort } = APIS[provider];

            return $$openai.create({ name, baseUrl, wire, effort, apiKey, model, models, quickModel, fetch });
        }

        throw new AgentError('The stored connection is not complete. Connect your provider again.', 'not_connected');
    }

    async function examineGrok(owner: string, input: ConnectionInput, before: ConnectionRecord | undefined, signal: AbortSignal): Promise<Examined> {

        const setup = await findGrok(owner);

        // The first real start of the CLI unpacks hundreds of megabytes, which a server spares for users who signed in.
        if (place === 'server' && !(await $$grok.status(setup)).signedIn) throw new Refusal(notSignedIn(setup));

        const { signedIn, models } = await $$grok.check(setup, signal);

        if (!signedIn) throw new Refusal(notSignedIn(setup));

        // Without a list the CLI still has a default of its own.
        const chosen = models.length || input.model ? pick(models, input.model, before?.model) : undefined;

        return { record: { provider: 'grok-build', model: chosen, models: switchModels(models, chosen) }, models, setup };
    }

    async function examineCustom(input: ConnectionInput, before: ConnectionRecord | undefined, signal: AbortSignal): Promise<Examined> {

        const address = input.baseUrl ?? before?.baseUrl;

        const baseUrl = address && plainAddress(address);

        if (!baseUrl) throw new Refusal(problem('unreachable', 'Enter an address such as http://localhost:11434/v1.', { title: 'This address cannot be used' }));

        // A stored key goes only where it was meant to go, never to a new address.
        const apiKey = input.apiKey ?? (before?.baseUrl === baseUrl ? before.apiKey : undefined);

        const ids = await $$openai.listModels({ name: CUSTOM, baseUrl, apiKey, fetch, signal }).catch((error: unknown) => {

            // Some servers answer requests but have no list. The name of the model then has to be typed.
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

        const option = offered.find((entry) => entry.id === id);

        if (!option) throw new Refusal(problem('not_allowed', 'This provider is not offered here. Choose another one.'));

        const before = stored?.provider === id ? stored : undefined;

        if (id === 'demo') return { record: { provider: id }, models: [] };

        if (id === 'grok-build') return examineGrok(owner, input, before, signal);

        if (id === 'custom') return examineCustom(input, before, signal);

        const apiKey = input.apiKey ?? before?.apiKey;

        if (!apiKey) throw new Refusal(problem('key_missing', 'Enter your API key for ' + option.name + '.', { docsUrl: option.keyUrl }));

        if (id === 'anthropic') {

            const models = await listClaudeModels({ apiKey, fetch, signal });

            return { record: { provider: id, apiKey, model: pick(models, input.model, before?.model) }, models };
        }

        if (!isApi(id)) throw new Refusal(problem('not_allowed', 'This provider is not offered here. Choose another one.'));

        const api = APIS[id];

        const ids = await $$openai.listModels({ name: api.name, baseUrl: api.baseUrl, apiKey, fetch, signal });

        const models = offerModels(ids, api);

        const chosen = pick(models, input.model, before?.model);

        const quickModel = api.quickModel && ids.includes(api.quickModel) ? api.quickModel : undefined;

        return { record: { provider: id, apiKey, model: chosen, models: switchModels(models, chosen, api.models), quickModel }, models };
    }

    return { here, describe, notSignedIn, findGrok, create, examine };
}
