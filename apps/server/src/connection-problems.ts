import { $$grok, AgentError } from '@repo/agent';
import type { AgentProblem, AgentProblemCode, ProviderOption } from '@repo/types';

// The words for everything that can be wrong with a provider that has an API. What can be
// wrong with the Grok Build CLI is described in @repo/agent.

const TITLES: Record<AgentProblemCode, string> = {
    not_connected: 'No AI provider is connected',
    cli_missing: 'Grok Build is not installed',
    cli_broken: 'Grok Build does not work',
    cli_outdated: 'Grok Build is out of date',
    not_signed_in: 'Not signed in to Grok Build',
    sign_in_failed: 'The sign-in did not finish',
    key_missing: 'An API key is needed',
    key_refused: 'The API key was refused',
    no_credit: 'No credit is left',
    rate_limited: 'The usage limit is reached',
    model_unavailable: 'This model is not available',
    tools_unsupported: 'This model cannot use tools',
    context_too_long: 'The design is too long for this model',
    unreachable: 'The provider cannot be reached',
    timed_out: 'The provider took too long',
    provider_failed: 'The provider reported an error',
    not_allowed: 'This is not possible here',
};

/** Longest reason the contract allows. */
const MAX_DETAIL = 600;

/** Takes a key out of a text, wherever the provider repeated it. */
export function hideKey(text: string, key: string | undefined) {

    return key ? text.replaceAll(key, '…') : text;
}

export function problem(code: AgentProblemCode, detail: string, extra: Partial<Pick<AgentProblem, 'title' | 'docsUrl'>> = {}): AgentProblem {

    return { code, title: TITLES[code], detail: detail.slice(0, MAX_DETAIL), steps: [], ...extra };
}

export const NOT_CONNECTED = problem('not_connected', 'Choose the AI provider the design agent should use.');

/** The problem as one sentence for the chat. */
export function sentence({ title, detail }: AgentProblem) {

    return title + '. ' + detail;
}

/** What went wrong with a provider, for its user. Nothing of an unexpected error is shown. */
export function explain(
    error: unknown,
    { option, key, setup }: { option: Pick<ProviderOption, 'id' | 'name' | 'keyUrl'>; key?: string; setup?: { executable: string; loginHome: string } },
): AgentProblem {

    if (error instanceof AgentError) {

        const message = hideKey(error.message, key);

        const code = error.code ?? 'provider_failed';

        if (option.id === 'grok-build') return $$grok.problem(code, { ...setup, message });

        const aboutKey = code === 'key_missing' || code === 'key_refused' || code === 'no_credit';

        return problem(code, message, aboutKey ? { docsUrl: option.keyUrl } : {});
    }

    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return problem('timed_out', option.name + ' gave no answer in time. Try again.');

    console.error('A provider failed unexpectedly', error instanceof Error ? error.name : 'unknown error');

    return problem('provider_failed', 'Something unexpected went wrong with ' + option.name + '. Try again.');
}
