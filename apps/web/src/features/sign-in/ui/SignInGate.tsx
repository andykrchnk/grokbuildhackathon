import { useEffect, type ReactNode } from 'react';

import { onUnauthorized } from '@/shared/api/http';

import { useSession, useSessionExpiry } from '../api/session';

import { SignInScreen } from './SignInScreen';
import { Unreachable } from './Unreachable';

/** Shows the app only to a signed-in user; the server enforces the same rule on every API call. */
export function SignInGate({ children }: { children: ReactNode }) {

    const session = useSession();

    const expire = useSessionExpiry();

    useEffect(() => onUnauthorized(expire), [expire]);

    if (session.data) return children;

    if (session.data === null) return <SignInScreen />;

    // No answer yet. One failed try may be a hiccup, so the page stays empty that long.
    return session.failureCount > 1 ? <Unreachable /> : null;
}
