import { useEffect, type ReactNode } from 'react';

import { isSomebodyElse, startOver, useSession, useSessionChecks } from '../api/session';

import { SignInScreen } from './SignInScreen';
import { Unreachable } from './Unreachable';

/** Shows the app only to a signed-in user; the server enforces the same rule on every API call. */
export function SignInGate({ children }: { children: ReactNode }) {

    const { data: session, failureCount } = useSession();

    useSessionChecks();

    const other = session !== undefined && isSomebodyElse(session);

    const username = session?.state === 'in' ? session.account?.username : undefined;

    useEffect(() => {

        if (other) startOver(username);
    }, [other, username]);

    // No answer yet. One failed try may be a hiccup, so the page stays empty that long.
    if (!session) return failureCount > 1 ? <Unreachable /> : null;

    if (session.state === 'leaving' || other) return null;

    if (session.state === 'out') return <SignInScreen providers={session.providers} passwords={session.passwords} ended={session.last !== undefined} />;

    return children;
}
