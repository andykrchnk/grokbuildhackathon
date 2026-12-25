import type { AgentProblem, ConnectionStatus, OtherConnection, ProviderOption, SignIn } from '@repo/types';

import { optionOf, ownOthers } from './problems.ts';

/** Where a key is kept, said before somebody enters one. */
export function keyPlace(place: ConnectionStatus['place']) {

    return place === 'computer' ? 'Kept in a file on this computer that only your user can read.' : 'Kept encrypted on this server and never shown again.';
}

/** What the form is called. A server of the user has no name of its own. */
export function formTitle({ needs, name }: Pick<ProviderOption, 'needs' | 'name'>) {

    return needs === 'address' ? 'Connect a local or other server' : 'Connect ' + name;
}

/** What a provider is called inside a sentence. */
function inSentence(option: Pick<ProviderOption, 'id' | 'needs' | 'name'>) {

    if (option.needs === 'address') return 'your server';

    return option.id === 'demo' ? 'the demo' : option.name;
}

/** Whether it is connected for everything, or only for agents of a team. */
interface Purpose {
    team?: boolean;
}

/** Who gets to see the work, and what the two steps of the form cost. */
export function beforeConnecting(option: Pick<ProviderOption, 'id' | 'needs' | 'name'>, { team }: Purpose = {}) {

    const target = inSentence(option);

    return {
        cost: 'Checking only lists the models. Connecting sends one tiny test request to ' + target + '.',
        data: team ? 'Agents that run on it send your prompts and designs to ' + target + '.' : 'From then on your prompts and designs go to ' + target + '.',
    };
}

/** What using a command line tool means, where its name and what it is stand above already. */
export function beforeUsing({ name }: Pick<ProviderOption, 'name'>, { team }: Purpose = {}) {

    return team
        ? 'Installed and signed in. Agents that run on it send your prompts and designs to ' + name + ', and their work counts toward the limits of your account.'
        : 'Installed and signed in. Once you use it, your prompts and designs go to ' + name + ', and each run counts toward the limits of your account.';
}

/** What connecting one more AI for a team is about, and that it changes nothing else. */
export function beforeJoining({ provider, options }: Pick<ConnectionStatus, 'provider' | 'options'>) {

    const lead = optionOf(options, provider);

    return 'Agents of your team can run on it.' + (lead ? ' The lead stays on ' + inSentence(lead) + '.' : '');
}

/** What the connections beside the one in use are for. Not every provider can build in a team, or lead one. */
export function aboutOthers({ provider: lead, others, options }: Pick<ConnectionStatus, 'provider' | 'others' | 'options'>) {

    // An agent on the provider of the lead runs on the same connection as the lead.
    return optionOf(options, lead)?.teams && others.some(({ provider }) => provider !== lead && optionOf(options, provider)?.teams)
        ? 'Agents of your team can run on these. You can also switch to one at any time.'
        : 'Still connected, so you can switch back at any time.';
}

/** The button that makes a connected provider the one in use. */
export function switchLabel(option: Pick<ProviderOption, 'id' | 'needs' | 'name'>) {

    return 'Switch to ' + inSentence(option);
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

    if (source === 'server') return place === 'server' ? 'Set up by this server' : 'Set up in the settings of the server on this computer';

    if (keyEnding) return 'Your key, ending in ' + keyEnding;

    return optionOf(options, provider)?.needs === 'sign-in' ? 'Your account, signed in on this ' + place : 'Your server, without a key';
}

/** Whose the connection beside the one in use is, and what it cannot do. */
export function otherOwnership({ provider, source, keyEnding }: OtherConnection, { place, options }: Pick<ConnectionStatus, 'place' | 'options'>) {

    const whose = ownership({ provider, source, keyEnding, place, options });

    return optionOf(options, provider)?.teams ? whose : whose + '. It cannot join a team.';
}

/** A problem as one text, where there is no room for a notice. */
export function problemText({ title, detail, hint }: Pick<AgentProblem, 'title' | 'detail' | 'hint'>) {

    return [title, detail, hint].filter(Boolean).join('. ').replaceAll('..', '.');
}

/** The button that removes a connection for good. */
export function removeLabel({ keyEnding }: Pick<ConnectionStatus, 'keyEnding'>) {

    return keyEnding ? 'Remove the key' : 'Stop using it';
}

/** What removing the own provider leads to. */
export function afterRemoving({ fallback, place, options, others }: Pick<ConnectionStatus, 'fallback' | 'place' | 'options' | 'others'>) {

    const next = optionOf(options, ownOthers({ others })[0]?.provider);

    if (next) return 'The next run uses ' + inSentence(next) + ', which is connected too.';

    if (fallback) return 'The next run uses ' + (optionOf(options, fallback)?.name ?? 'the provider of this server') + ' again, set up by this server.';

    return place === 'computer' ? 'You then choose a provider again.' : 'No run can start until you connect another one.';
}

/** What removing a connection beside the one in use leads to. */
export function afterRemovingOther({ teams }: Pick<ProviderOption, 'teams'>) {

    return teams ? 'Agents of your team that run on it then use the AI of the lead.' : 'You can connect it again at any time.';
}

/** What to do on the page of a sign-in. One of them asks to compare a code with a terminal, which nobody has open here, so the code is told instead. */
export function whileSigningIn({ url, code, asksForCode }: Pick<SignIn, 'url' | 'code' | 'asksForCode'>) {

    if (asksForCode) return 'Finish signing in in the browser tab that opened. It ends with a code: copy it and paste it here.';

    if (code) return 'Open the sign-in page and enter this code there. This page goes on by itself.';

    const shown = /[?&]user_code=([A-Z0-9-]{4,20})(?:&|$)/i.exec(url)?.[1];

    if (!shown) return 'Finish signing in in the browser tab that opened. This page goes on by itself.';

    return 'If the browser tab shows the code ' + shown + ', continue there and allow access. You need no terminal. This page goes on by itself.';
}

/** The same in a notice, which has no room for a code. */
export function waitingFor({ code, asksForCode }: Pick<SignIn, 'code' | 'asksForCode'>) {

    if (asksForCode) return 'Finish it in the browser tab that opened. It ends with a code that you enter here.';

    return code ? 'It needs a code that you enter on the sign-in page.' : 'Finish it in the browser tab that opened. This page goes on by itself.';
}

/**
 * What somebody has to know before they enter the code of a sign-in elsewhere. That page warns of codes from websites,
 * and with reason: whoever shows the code gets the sign-in. So this says who that is, and leaves the choice to the person.
 */
export function beforeEnteringCode({ name, app }: { /** The tool. */ name: string; app: string }) {

    return {
        place: 'This signs in ' + name + ' on the ' + app + ' server, not on your computer. If you do not want that, cancel.',
        setting: 'Device code login has to be on in the security settings of ChatGPT. Use a personal plan. The account of a workspace does not work here.',
    };
}
