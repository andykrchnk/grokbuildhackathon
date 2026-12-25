import type { ConnectionStatus, ProviderOption } from '@repo/types';

/** What agents of a team can run on beside the provider in use. The demo only plays a script. */
export function teamOptions({ provider, options }: Pick<ConnectionStatus, 'provider' | 'options'>) {

    return options.filter((option) => option.teams && option.id !== 'demo' && option.id !== provider);
}

/** What there is to choose from, sorted by what the user has to bring. The demo stands apart from all of them. */
export function groupProviders({ place, options }: Pick<ConnectionStatus, 'place' | 'options'>) {

    const bring = (needs: ProviderOption['needs']) => options.filter((option) => option.needs === needs);

    const tools = bring('sign-in');

    return {
        tools: { title: place === 'computer' ? 'Tools on your computer' : 'Tools on this server', options: tools },
        /** Whether the other tools need a word, because here they are not to be had and on the person's own computer they are. */
        hasToolsElsewhere: place === 'server' && tools.every((option) => option.id === 'grok-build'),
        keys: { title: 'Your own API key', options: bring('key') },
        // No title: its only option is called "Local or other server" itself.
        servers: { options: bring('address') },
    };
}
