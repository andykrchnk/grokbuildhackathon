import {
    ConnectionInputZod,
    ModelIdZod,
    type AgentModel,
    type AgentProblem,
    type AgentProblemCode,
    type ConnectionCheck,
    type ConnectionInput,
    type ConnectionStatus,
    type OtherConnection,
    type ProviderId,
    type ProviderOption,
} from '@repo/types';

import { connectionOf, hasForm } from './problems.ts';

// The form of a provider with a key or an address, as plain state: enter, check, pick a
// model, connect. The key lives here and nowhere else, and only until it is connected.

export type FormField = 'apiKey' | 'baseUrl' | 'model';

export interface FormState {
    provider: ProviderId;
    apiKey: string;
    baseUrl: string;
    model: string;
    /** `edit` until the entry was checked; every change of the key or the address goes back to it. */
    stage: 'edit' | 'checking' | 'checked' | 'saving' | 'done';
    /** Offered by the last check; empty when the provider names none, so the user types one. */
    models: readonly AgentModel[];
    /**
     * The own server did not answer the question for its models as expected. Usually it is down or has another address,
     * but one that works can also get only this wrong. So a model can be named and tried without a list.
     */
    unlisted: boolean;
    problem?: AgentProblem;
    invalid?: { field: FormField; message: string };
    /** The request itself failed, which says nothing about the provider. */
    failure?: string;
    /** Counts the requests and changes, so a late answer to an older entry is dropped. */
    turn: number;
}

export type FormEvent =
    | { type: 'edit'; field: 'apiKey' | 'baseUrl'; value: string }
    | { type: 'model'; value: string }
    | { type: 'invalid'; field: FormField; message: string }
    | { type: 'check' }
    | { type: 'save' }
    | { type: 'answer'; turn: number; check: ConnectionCheck }
    | { type: 'fail'; turn: number; message: string };

/** Addresses the two common programs listen on. */
export const LOCAL_SERVERS = [
    { name: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
    { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
] as const;

/** More models than this are searched instead of scrolled. */
export const SEARCH_FROM = 9;

/** The model to have picked after a check: the one picked before, else the one the server suggests. */
export function pickModel(models: readonly AgentModel[], suggested?: string, before?: string) {

    const offered = (id: string | undefined) => (models.some((model) => model.id === id) ? id : undefined);

    if (!models.length) return before || suggested || '';

    return offered(before) ?? offered(suggested) ?? models.find((model) => model.recommended)?.id ?? models[0].id;
}

/** Whether the server still has a key of this user for the provider, so the field may stay empty. */
export function hasStoredKey(status: ConnectionStatus, id: ProviderId) {

    return Boolean(connectionOf(status, id)?.keyEnding);
}

/**
 * What to send to use a connected provider as it is. The server has its key. It also remembers the model of a
 * command line tool, and takes another one when the tool has lost it, which nobody could change here.
 */
export function reconnect({ provider, model, baseUrl }: OtherConnection, option: ProviderOption): Omit<ConnectionInput, 'apiKey'> {

    return hasForm(option) ? { provider, model, baseUrl } : { provider };
}

/** Whether the form has nothing to ask first, because its key or address is stored. */
export function canResume(status: ConnectionStatus, { id, needs }: Pick<ProviderOption, 'id' | 'needs'>) {

    return hasStoredKey(status, id) || (needs === 'address' && connectionOf(status, id) !== undefined);
}

export function startForm(id: ProviderId, status: ConnectionStatus): FormState {

    const stored = connectionOf(status, id);

    return {
        provider: id,
        apiKey: '',
        baseUrl: id === 'custom' ? stored?.baseUrl || LOCAL_SERVERS[0].baseUrl : '',
        model: stored?.model ?? '',
        stage: 'edit',
        models: [],
        unlisted: false,
        turn: 0,
    };
}

/** Whether the name of the model has to be typed, because there is no list to pick from. */
export function typesModel({ stage, models, unlisted }: FormState) {

    return unlisted || ((stage === 'checked' || stage === 'saving' || stage === 'done') && !models.length);
}

/** Where a changed entry stands. Without a list there is nothing to check first, so a named model is tried right away. */
function changed(state: FormState): FormState {

    return { ...state, stage: state.unlisted && state.model.trim() ? 'checked' : 'edit' };
}

/** Problems a new key or address solves; the others leave the checked entry as it is. */
const reopens: ReadonlySet<AgentProblemCode> = new Set(['key_missing', 'key_refused', 'not_allowed', 'unreachable']);

function answered(state: FormState, check: ConnectionCheck): FormState {

    const saving = state.stage === 'saving';

    if (!check.ok) {

        const { problem } = check;

        // The other providers always have a list.
        if (!saving) return { ...state, stage: 'edit', problem, unlisted: state.unlisted || (state.provider === 'custom' && problem.code === 'unreachable') };

        return reopens.has(problem.code) ? changed({ ...state, problem }) : { ...state, stage: 'checked', problem };
    }

    // From here on only the server has the key.
    if (saving) return { ...state, stage: 'done', apiKey: '' };

    return { ...state, stage: 'checked', models: check.models, unlisted: false, model: pickModel(check.models, check.model, state.model) };
}

export function formReducer(state: FormState, event: FormEvent): FormState {

    const clean = { ...state, problem: undefined, invalid: undefined, failure: undefined };

    switch (event.type) {
        case 'edit':
            return changed({
                ...clean,
                [event.field]: event.value,
                models: [],
                // Another server has other models, and one that lists none would keep the old name.
                ...(event.field === 'baseUrl' ? { model: '', unlisted: false } : {}),
                turn: state.turn + 1,
            });
        case 'model':
            return state.unlisted ? changed({ ...clean, model: event.value }) : { ...clean, model: event.value };
        case 'invalid':
            return { ...clean, invalid: { field: event.field, message: event.message } };
        case 'check':
            return { ...clean, stage: 'checking', turn: state.turn + 1 };
        case 'save':
            return { ...clean, stage: 'saving', turn: state.turn + 1 };
        case 'answer':
            return event.turn === state.turn ? answered(clean, event.check) : state;
        case 'fail':
            return event.turn === state.turn ? { ...clean, stage: state.stage === 'saving' ? 'checked' : 'edit', failure: event.message } : state;
    }
}

interface FormContext {
    option: ProviderOption;
    /** The server has a key, so the field may stay empty. */
    stored: boolean;
    /** Connects it for agents of a team, so the provider in use stays. */
    team?: boolean;
}

/** The request for what was entered, or the field that is wrong and why. */
export function readForm(state: FormState, { option, stored, team }: FormContext): { input: ConnectionInput } | { field: FormField; message: string } {

    const apiKey = state.apiKey.trim();

    if (!apiKey && option.needs === 'key' && !stored) return { field: 'apiKey', message: 'Enter a key first.' };

    const input = {
        provider: state.provider,
        ...(apiKey ? { apiKey } : {}),
        ...(option.needs === 'address' ? { baseUrl: state.baseUrl.trim() } : {}),
        ...(state.stage === 'checked' ? { model: state.model.trim(), ...(team ? { team } : {}) } : {}),
    };

    if (state.stage === 'checked' && !ModelIdZod.safeParse(state.model.trim()).success)
        return { field: 'model', message: state.model.trim() ? 'This is not a model name.' : typesModel(state) ? 'Enter the name of a model first.' : 'Choose a model first.' };

    const parsed = ConnectionInputZod.safeParse(input);

    if (parsed.success) return { input: parsed.data };

    const [issue] = parsed.error.issues;

    const field = issue.path[0];

    return { field: field === 'baseUrl' || field === 'model' ? field : 'apiKey', message: issue.message };
}

/**
 * A key that looks like one of another provider, in words. Sending it would show it to the
 * wrong company, so the form asks once before it does.
 */
export function doubtKey(apiKey: string, option: ProviderOption, options: readonly ProviderOption[]) {

    const key = apiKey.trim();

    const { name, keyHint } = option;

    if (!key || !keyHint) return undefined;

    const owner = options
        .filter((other) => other.keyHint && key.startsWith(other.keyHint))
        // `sk-ant-` also starts with `sk-`.
        .sort((a, b) => (b.keyHint?.length ?? 0) - (a.keyHint?.length ?? 0))
        .at(0);

    if (owner && owner.id !== option.id) return 'This looks like a key for ' + owner.name + ', not ' + name + '.';

    return key.startsWith(keyHint) ? undefined : name + ' keys usually start with ' + keyHint + '.';
}
