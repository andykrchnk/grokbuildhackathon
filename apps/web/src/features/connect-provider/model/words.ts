import type { ConnectionStatus, ProviderOption } from '@repo/types';

import { optionOf } from './problems.ts';

/** Where a key is kept, said before somebody enters one. */
export function keyPlace(place: ConnectionStatus['place']) {

    return place === 'computer' ? 'Kept in a file on this computer that only your user can read.' : 'Kept encrypted on this server and never shown again.';
}

/** What the form is called. A server of the user has no name of its own. */
export function formTitle({ needs, name }: Pick<ProviderOption, 'needs' | 'name'>) {

    return needs === 'address' ? 'Connect a local or other server' : 'Connect ' + name;
}

/** Who gets to see the work, and what the two steps of the form cost. */
export function beforeConnecting({ needs, name }: ProviderOption) {

    const target = needs === 'address' ? 'your server' : name;

    return {
        cost: 'Checking only lists the models. Connecting sends one tiny test request to ' + target + '.',
        data: 'From then on your prompts and designs go to ' + target + '.',
    };
}

export function currentName({ provider, options }: Pick<ConnectionStatus, 'provider' | 'options'>) {

    return optionOf(options, provider)?.name;
}

/** Whose connection it is, in one line. */
export function ownership({ provider, source, place, keyEnding, options }: Pick<ConnectionStatus, 'provider' | 'source' | 'place' | 'keyEnding' | 'options'>) {

    if (provider === 'demo') return 'Plays a script. No AI model is used.';

    if (source === 'server') return place === 'server' ? 'Set up by this server for everyone on it' : 'Set up in the settings of the server on this computer';

    if (keyEnding) return 'Your key, ending in ' + keyEnding;

    return optionOf(options, provider)?.needs === 'sign-in' ? 'Your account, signed in on this ' + place : 'Your server, without a key';
}

/** What removing the own provider leads to. */
export function afterRemoving({ fallback, place, options }: Pick<ConnectionStatus, 'fallback' | 'place' | 'options'>) {

    if (fallback) return 'The next run uses ' + (optionOf(options, fallback)?.name ?? 'the provider of this server') + ' again, set up by this server.';

    return place === 'computer' ? 'You then choose a provider again.' : 'No run can start until you connect another one.';
}
