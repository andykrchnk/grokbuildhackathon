import { useEffect, type ReactNode } from 'react';

import { onUnauthorized } from '@/shared/api/http';

import { isSomebodyElse, startOver, useSession, useSessionExpiry } from '../api/session';

import { SignInScreen } from './SignInScreen';
import { Unreachable } from './Unreachable';

/** Shows the app only to a signed-in user; the server enforces the same rule on every API call. */
export function SignInGate({ children }: { children: ReactNode }) {

    const { data: session, failureCount } = useSession();

    const expire = useSessionExpiry();

    const other = session !== undefined && isSomebodyElse(session);

    useEffect(() => onUnauthorized(expire), [expire]);

    useEffect(() => {

        if (other) startOver();
    }, [other]);

    // No answer yet. One failed try may be a hiccup, so the page stays empty that long.
    if (!session) return failureCount > 1 ? <Unreachable /> : null;

    if (session.state === 'leaving' || other) return null;

    if (session.state === 'out') return <SignInScreen providers={session.providers} passwords={session.passwords} ended={session.last !== undefined} />;

    return children;
}
