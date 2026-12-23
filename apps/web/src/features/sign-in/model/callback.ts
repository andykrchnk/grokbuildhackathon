import { SignInErrorZod, SignInProviderZod, type SignInError, type SignInProvider } from '@repo/types';

export const serviceNames: Record<SignInProvider, string> = { google: 'Google', github: 'GitHub' };

/** A sign-in with a service that did not work. `unknown` stands for any word that this page does not know. */
export interface FailedSignIn {
    error: SignInError | 'unknown';
    provider?: SignInProvider;
}

export interface Returned {
    failure?: FailedSignIn;
    /** Somebody went away to prove who they are, because they want to delete their account. */
    deleting: boolean;
}

/** The page that a sign-in leads back to before an account is deleted. */
export const DELETING = '/?account=delete';

const ERROR = 'sign-in';

const PROVIDER = 'with';

const ACCOUNT = 'account';

/** Reads what the server wrote into the address after a sign-in, and the query without it. */
export function readReturn(query: string): { returned: Returned; query: string } {

    const params = new URLSearchParams(query);

    const error = params.get(ERROR);

    const returned: Returned = {
        failure: error === null ? undefined : { error: SignInErrorZod.safeParse(error).data ?? 'unknown', provider: SignInProviderZod.safeParse(params.get(PROVIDER)).data },
        deleting: params.get(ACCOUNT) === 'delete',
    };

    const own = [ERROR, PROVIDER, ACCOUNT].filter((name) => params.has(name));

    if (!own.length) return { returned, query };

    own.forEach((name) => params.delete(name));

    return { returned, query: params.size ? '?' + params : '' };
}

/** What went wrong, only in words of this page: anybody can put any text into a link. */
export function describeFailure({ error, provider }: FailedSignIn, app: string) {

    const name = provider && serviceNames[provider];

    switch (error) {
        case 'canceled':
            return 'Sign-in was canceled. Try again when you are ready.';
        case 'expired':
            return 'That took too long. Try again.';
        case 'refused':
            return (name ?? 'The service') + ' did not confirm the sign-in. Try again.';
        case 'unreachable':
            return 'Could not reach ' + (name ?? 'the service') + '. Try again in a moment.';
        case 'cookie':
            return 'Your browser did not keep the sign-in. Allow cookies for this site, then try again.';
        case 'off':
            return 'Signing in with ' + (name ?? 'this service') + ' is not available here.';
        case 'full':
            return app + ' takes no new accounts right now. Try again later.';
        case 'busy':
            return 'Too many attempts. Try again in 15 minutes.';
        case 'other':
            return 'That is a different account. Choose the one you want to delete.';
        case 'deleting':
            return 'Your old account is still being deleted. Try again later.';
        case 'unknown':
            return 'The sign-in did not work. Try again.';
    }
}

/** The server takes no longer address than this. */
const BACK_MAX = 300;

/** Where a sign-in leads back to: the shared project somebody opened, else nothing, which means the start. */
export function backTo({ pathname, search }: Pick<Location, 'pathname' | 'search'>) {

    const back = pathname + search;

    return back.startsWith('/?') && back.length <= BACK_MAX ? back : undefined;
}
