import { MAX_WORKING, type AgentProblemCode, type ConnectionStatus, type ProviderId, type TeamAgent, type TeamProvider } from '@repo/types';

import type { TeamOffers } from './team-setup.ts';

// What an agent of a team can run on, as a list to choose from: the models of every connected AI, under its name.

/** Stands for the model of the lead in the list. No option has this ID, because each of them has a slash in it. */
export const AS_LEAD = '*';

export interface AiOption {
    id: string;
    /** In the list, under the name of its AI. */
    label: string;
    /** In a list without such names. */
    full: string;
    /** In the closed control. An AI other than the one of the lead is named, because nothing else says it there. */
    closed: string;
    /** What the agent gets. */
    choice: Pick<TeamAgent, 'provider' | 'model'>;
}

export interface AiGroup {
    provider?: ProviderId;
    /** The AI and what is wrong with it. Absent while there is only one, or where the server does not name it. */
    heading?: string;
    /** The name alone, under the same conditions. */
    name?: string;
    /** The AI of the lead. */
    leads: boolean;
    options: readonly AiOption[];
}

type Connection = Pick<ConnectionStatus, 'provider' | 'problem' | 'others' | 'options'>;

/** Why an AI may not work, in a word or two. An agent can be given to it all the same: the lead's AI takes over when it fails. */
const hints: Record<Exclude<AgentProblemCode, 'not_connected'>, string> = {
    cli_missing: 'not installed',
    cli_broken: 'not working',
    cli_outdated: 'update needed',
    not_signed_in: 'signed out',
    sign_in_failed: 'signed out',
    key_missing: 'key missing',
    key_refused: 'key refused',
    no_credit: 'no credit left',
    rate_limited: 'limit reached',
    model_unavailable: 'model not available',
    tools_unsupported: 'model does not fit',
    context_too_long: 'not working',
    unreachable: 'not answering',
    timed_out: 'not answering',
    provider_failed: 'not working',
    not_allowed: 'no access',
};

function hintOf(provider: ProviderId | undefined, connection: Connection | undefined) {

    if (!provider || !connection) return undefined;

    const inUse = connection.provider === provider;

    const { problem } = (inUse ? connection : connection.others.find((other) => other.provider === provider)) ?? {};

    // The status tells of a failed sign-in whatever tool it was for. How this one stands is known from its option.
    const { code } = (inUse && problem?.code === 'sign_in_failed' ? connection.options.find(({ id }) => id === provider)?.problem : problem) ?? {};

    // This one asks the person to choose an AI. It says nothing about the one that the server brings.
    return code && code !== 'not_connected' ? hints[code] : undefined;
}

/** The AIs that were connected a moment ago and whose models are not here yet. An agent can have them already. */
function arriving(crew: readonly TeamProvider[], connection: Connection | undefined): TeamProvider[] {

    const { others = [], options = [] } = connection ?? {};

    return others.flatMap(({ provider }) => {

        const option = options.find(({ id }) => id === provider);

        return option?.teams && !crew.some((ai) => ai.provider === provider) ? [{ provider, name: option.name, models: [] }] : [];
    });
}

/** What an agent can run on, the AI of the lead first and each with its default first. */
export function aiGroups({ models, provider: lead, crew }: TeamOffers, connection?: Connection): AiGroup[] {

    const known = [...crew, ...arriving(crew, connection)];

    // The models of the lead count also where the server does not say whose they are.
    const all: readonly Partial<TeamProvider>[] = known.some((ai) => ai.provider === lead) ? known : [{ provider: lead, models: [...models] }, ...known];

    const alone = all.length === 1;

    // With one AI that offers no choice, its default is the model of the lead.
    if (alone && !all[0]?.models?.length) return [];

    return all.map(({ provider, name, models: offered = [] }): AiGroup => {

        const leads = provider === lead;

        const hint = hintOf(provider, connection);

        const option = (label: string, model?: string, note = ''): AiOption => ({
            id: (provider ?? '') + '/' + (model ?? ''),
            label: label + note,
            full: label + (alone || !name ? '' : ' · ' + name) + note,
            closed: label + (leads || !name ? '' : ' · ' + name) + note,
            choice: { provider, model },
        });

        return {
            provider,
            leads,
            ...(alone || !name ? {} : { name, heading: name + (hint ? ' (' + hint + ')' : '') }),
            options: offered.length ? offered.map(({ id, label, highUsage }) => option(label, id, highUsage ? ' (high usage)' : '')) : [option('Default model')],
        };
    });
}

/** The option an agent has now, which is what `keepOffered` leaves of its choice. */
export function aiOf({ provider, model }: Pick<TeamAgent, 'provider' | 'model'>, groups: readonly AiGroup[]) {

    const group = groups.find((one) => (provider ? one.provider === provider : one.leads));

    const picked = model ? group?.options.find((option) => option.choice.model === model) : undefined;

    // An agent on an AI of its own has the default of that one, which comes first. On the AI of the lead it has the model of the lead.
    return (picked ?? (group?.leads ? undefined : group?.options[0]))?.id ?? AS_LEAD;
}

const either = new Intl.ListFormat('en', { type: 'disjunction' });

/** How many agents of a team work at the same time, in words. A small server has room for only one or two that are programs. */
export function paceOf({ crew, programs = MAX_WORKING }: { crew: readonly TeamProvider[]; programs?: number }) {

    const tools = crew.filter((ai) => ai.program);

    if (!tools.length || programs >= MAX_WORKING) return 'Up to three agents work at the same time.';

    if (tools.length < crew.length)
        return 'Up to three agents work at the same time, but only ' + (programs > 1 ? 'two' : 'one') + ' of them on ' + either.format(tools.map(({ name }) => name)) + '.';

    return programs > 1 ? 'Up to two agents work at the same time.' : 'This server has room for one agent at a time, so they take turns.';
}

/** Whether every word of a query is in the text, so "opus code" finds "Opus 5.6 · Claude Code". */
export function hasWords(text: string, query: string) {

    const where = text.toLowerCase();

    return query
        .toLowerCase()
        .split(/\s+/)
        .every((word) => where.includes(word));
}
