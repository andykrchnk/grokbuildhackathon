import type { OpenAiOptions } from '@repo/agent';
import { ModelIdZod, type AgentModel, type ProviderId, type ProviderOption } from '@repo/types';

import { OWN_TOOLS, type OwnToolId, type UserToolId } from './cli-tools.ts';

// The ways to connect the design agent, in the order they are offered, and what the server
// knows about each: where its API is, and which of its models fit this work. `teams` stands where the
// provider has `hostTools`, which connections.test.ts compares.

export type Option = Omit<ProviderOption, 'available' | 'problem'>;

const OPTIONS: readonly Option[] = [
    {
        id: 'grok-build',
        name: 'Grok Build',
        detail: 'Works with your own Grok Build sign-in. No API key needed.',
        needs: 'sign-in',
        recommended: true,
        teams: true,
        canSignIn: true,
    },
    { id: 'claude-code', name: 'Claude Code', detail: 'Works with your own Claude Code sign-in on this computer.', needs: 'sign-in', teams: true, canSignIn: false },
    // Nobody has tried these two with a live account here.
    { id: 'codex', name: 'Codex', detail: 'Works with your own Codex sign-in on this computer.', needs: 'sign-in', canSignIn: false },
    { id: 'antigravity', name: 'Antigravity', detail: 'Works with your own Antigravity sign-in on this computer.', needs: 'sign-in', canSignIn: false },
    {
        id: 'xai',
        name: 'Grok API',
        detail: 'Grok models with your own API key from xAI.',
        needs: 'key',
        keyUrl: 'https://console.x.ai/team/default/api-keys',
        keyHint: 'xai-',
        teams: true,
    },
    {
        id: 'openai',
        name: 'OpenAI',
        detail: 'GPT models with your own API key.',
        needs: 'key',
        keyUrl: 'https://platform.openai.com/settings/organization/api-keys',
        keyHint: 'sk-',
        teams: true,
    },
    {
        id: 'anthropic',
        name: 'Claude',
        detail: 'Claude models with your own Anthropic API key.',
        needs: 'key',
        keyUrl: 'https://console.anthropic.com/settings/keys',
        keyHint: 'sk-ant-',
        teams: true,
    },
    {
        id: 'google',
        name: 'Google Gemini',
        detail: 'Gemini models with your own API key.',
        needs: 'key',
        keyUrl: 'https://aistudio.google.com/apikey',
        keyHint: 'AIza',
        teams: true,
    },
    {
        id: 'openrouter',
        name: 'OpenRouter',
        detail: 'Models of many companies with one API key.',
        needs: 'key',
        keyUrl: 'https://openrouter.ai/keys',
        keyHint: 'sk-or-',
        teams: true,
    },
    { id: 'custom', name: 'Local or other server', detail: 'Ollama, LM Studio or any server with an OpenAI-compatible API.', needs: 'address', teams: true },
    { id: 'demo', name: 'Scripted demo', detail: 'Plays a prepared design without an AI model, to look around.', needs: 'nothing', teams: true },
];

/** What is said of these where every user signs in to them in the app, as to Grok Build. */
const USER_TOOL_DETAILS: Readonly<Record<UserToolId, string>> = {
    'claude-code': 'Works with your own Claude Pro or Max plan. You sign in here, no API key needed.',
    codex: 'Works with your own personal ChatGPT plan. You sign in here, no API key needed.',
};

/** What a provider with an OpenAI-compatible API needs besides the key. */
export interface Api extends Pick<OpenAiOptions, 'name' | 'baseUrl' | 'wire' | 'effort'> {
    /** Models known to fit, the best first. */
    models: readonly AgentModel[];
    /** Model for suggestions, names and other short texts. */
    quickModel?: string;
    /** Which of the other models of a key can design, by ID; absent means all. */
    others?: RegExp;
}

type ApiId = 'xai' | 'openai' | 'google' | 'openrouter';

export const APIS: Record<ApiId, Api> = {
    xai: {
        name: 'Grok',
        baseUrl: 'https://api.grok.com/v1',
        wire: 'responses',
        effort: 'medium',
        models: [{ id: 'grok-4.7', label: 'Grok 4.7', detail: 'New designs and most changes', recommended: true }],
        others: /^grok-\d(?!.*(?:image|video|voice|audio|embed))/,
    },
    openai: {
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        wire: 'responses',
        effort: 'medium',
        models: [
            { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', detail: 'New designs and most changes', recommended: true },
            { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', detail: 'The hardest problems', highUsage: true },
            { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', detail: 'Quick edits and small fixes' },
        ],
        quickModel: 'gpt-6-luna',
        others: /^gpt-[5-9](?!.*(?:image|audio|realtime|transcribe|tts|search|embed))/,
    },
    google: {
        name: 'Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        wire: 'chat',
        // Its own default thinks longest.
        effort: 'medium',
        models: [
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon', detail: 'New designs and most changes', recommended: true },
            { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', detail: 'The hardest problems', highUsage: true },
            { id: 'gemini-helium', label: 'Gemini Helium', detail: 'Quick edits and small fixes' },
        ],
        quickModel: 'gemini-3.5-flash-lite',
        others: /^gemini-(?!.*(?:image|audio|live|tts|embed|computer|robotics))/,
    },
    openrouter: {
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        wire: 'responses',
        effort: 'medium',
        models: [
            { id: 'x-ai/grok-4.7', label: 'Grok 4.7', detail: 'New designs and most changes', recommended: true },
            { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', detail: 'New designs and most changes' },
            { id: 'google/gemini-4-neon', label: 'Gemini 4 Neon', detail: 'New designs and most changes' },
            { id: 'anthropic/claude-opus-5.6', label: 'Claude Opus 5.6', detail: 'The hardest problems', highUsage: true },
        ],
    },
};

export function isApi(id: ProviderId): id is ApiId {

    return Object.hasOwn(APIS, id);
}

export interface OptionsInput {
    place: 'computer' | 'server';
    demo: boolean;
    /** The tools of the person who runs TendonAI that this user may use. */
    tools: readonly OwnToolId[];
    /** The tools that every user signs in to here. */
    userTools?: readonly UserToolId[];
}

/** The options a user gets. Addresses users type and the script are for people on their own computer only. */
export function optionsFor({ place, demo, tools, userTools = [] }: OptionsInput): readonly Option[] {

    return OPTIONS.filter(({ id }) => {

        if (OWN_TOOLS.some((tool) => tool === id)) return [...tools, ...userTools].some((tool) => tool === id);

        return id === 'custom' ? place === 'computer' : id === 'demo' ? place === 'computer' && demo : true;
    }).map((option) => {

        const tool = userTools.find((id) => id === option.id);

        if (tool) return { ...option, detail: USER_TOOL_DETAILS[tool], canSignIn: true };

        return place === 'server' ? { ...option, detail: option.detail.replace('on this computer', 'on this server') } : option;
    });
}

export function optionOf(id: ProviderId): Pick<Option, 'id' | 'name' | 'keyUrl' | 'teams'> {

    return OPTIONS.find((option) => option.id === id) ?? { id, name: 'This provider' };
}

// OpenRouter alone lists several hundred.
const MAX_MODELS = 500;

/** The models of a key that fit this work: the known ones first, then the others by their ID. */
export function offerModels(ids: readonly string[], { models = [], others }: Partial<Pick<Api, 'models' | 'others'>> = {}): AgentModel[] {

    const listed = new Set(ids);

    const known = models.filter((model) => listed.has(model.id));

    const rest = [...listed]
        .filter((id) => ModelIdZod.safeParse(id).success && !known.some((model) => model.id === id) && (!others || others.test(id)))
        .map((id) => ({ id, label: id.slice(0, 80), detail: '' }));

    return [...known, ...rest].slice(0, MAX_MODELS);
}
