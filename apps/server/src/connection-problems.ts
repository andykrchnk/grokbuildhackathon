import { AgentError } from '@repo/agent';
import type { AgentProblem, AgentProblemCode, ProviderOption } from '@repo/types';

import { isCli, TOOLS, type OwnToolId, type UserToolId } from './cli-tools.ts';
import { optionOf } from './provider-options.ts';

// The words for everything that can be wrong with a provider that has an API. What can be
// wrong with a command line tool is described in @repo/agent.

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

/** The same words for a provider that nobody gets here and for one that belongs to somebody else. */
export const NOT_OFFERED = problem('not_allowed', 'This provider is not offered here. Choose another one.');

/** For a user whose tool the operator switched off or gave to another account. Their choice counts as none. `fallback`: the server brings a provider for everybody. */
export function notOfferedAnyMore({ name }: Pick<ProviderOption, 'name'>, fallback: boolean) {

    const next = fallback ? 'Your runs use the AI provider of this server until you choose another one.' : 'Choose another AI provider.';

    return problem('not_connected', 'This server does not offer ' + name + ' to your account any more. ' + next, { title: name + ' is switched off here' });
}

/**
 * A problem with a tool of the operator, for that person. The commands are typed on the server, where it matters
 * who does: the tool is looked for in one home only, and root would leave files there that belong to root. They
 * name no path for the same reason.
 */
export function onServer(id: OwnToolId, reason: AgentProblem): AgentProblem {

    // A server has no browser that the sign-in could open.
    const steps = id === 'codex' && reason.code === 'not_signed_in' ? reason.steps.map((step) => step + ' --device-auth') : reason.steps;

    const byOwner = steps.some((step) => !step.startsWith('sudo '));

    return { ...reason, steps, ...(byOwner && { hint: 'Run the command as the system user who owns the home folder of the tool.' }) };
}

/**
 * A problem with a tool that a user signed in to on a server, for that user. The words of a tool are for the person at
 * its computer. This one has no terminal there, so what has to be repaired is left to whoever runs the server.
 */
export function forUser(id: UserToolId, { code, title, detail }: AgentProblem): AgentProblem {

    const { name } = optionOf(id);

    if (code.startsWith('cli_'))
        return problem(code, 'Try again in a few minutes. If it goes on, only the person who runs this server can fix it. You can choose another AI provider.', {
            title: name + ' does not work here right now',
        });

    if (code === 'not_signed_in') return problem(code, 'Sign in again with your own account.', { title });

    const words = detail
        .replace(/the computer it runs on|this computer/g, 'this server')
        // Nobody but the operator can update the tool or repair the connection of the server.
        .replace(/ If (it happens again|that does not help), .+$/, '')
        .replace(/ Check the internet connection, then .+$/, ' Try again in a few minutes.');

    return problem(code, words, { title });
}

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

        if (isCli(option.id)) return TOOLS[option.id].problem(code, { executable: setup?.executable, loginHome: setup?.loginHome, message });

        const aboutKey = code === 'key_missing' || code === 'key_refused' || code === 'no_credit';

        return problem(code, message, aboutKey ? { docsUrl: option.keyUrl } : {});
    }

    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return problem('timed_out', option.name + ' gave no answer in time. Try again.');

    console.error('A provider failed unexpectedly', error instanceof Error ? error.name : 'unknown error');

    return problem('provider_failed', 'Something unexpected went wrong with ' + option.name + '. Try again.');
}
