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

/** What using a command line tool means, where its name and what it is stand above already. */
export function beforeUsing({ name }: Pick<ProviderOption, 'name'>) {

    return 'Installed and signed in. Once you use it, your prompts and designs go to ' + name + ', and each run counts toward the limits of your account.';
}

/** Where the commands that fix a tool have to run. */
export function terminalTitle(place: ConnectionStatus['place']) {

    return place === 'computer' ? 'Run in a terminal' : 'Run in a terminal on the server';
}

/** Stands for no choice of a model: the tool then takes its own. */
const OWN_MODEL = 'default';

/** The model in use, and the address of an own server. */
export function modelInUse({ model, baseUrl, provider, options }: Pick<ConnectionStatus, 'model' | 'baseUrl' | 'provider' | 'options'>) {

    const name = model === OWN_MODEL ? 'Default model of ' + (currentName({ provider, options }) ?? 'the provider') : model;

    return [name, baseUrl].filter(Boolean).join(' at ');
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

/** What to do on the page of a sign-in. It asks to compare a code with a terminal, which nobody has open here, so the code is told instead. */
export function whileSigningIn(url: string | undefined) {

    const code = url && URL.parse(url)?.searchParams.get('user_code');

    if (!code || !/^[A-Z0-9-]{4,20}$/i.test(code)) return 'Finish signing in in the browser tab that opened. This page goes on by itself.';

    return 'If the browser tab shows the code ' + code + ', continue there and allow access. You need no terminal. This page goes on by itself.';
}
