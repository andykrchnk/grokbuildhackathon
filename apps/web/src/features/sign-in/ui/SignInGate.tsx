import { useEffect, type ReactNode } from 'react';

import { onUnauthorized } from '@/shared/api/http';

import { useSession, useSessionExpiry } from '../api/session';

import { SignInScreen } from './SignInScreen';

/** Shows the app only to a signed-in user; the server enforces the same rule on every API call. */
export function SignInGate({ children }: { children: ReactNode }) {

    const session = useSession();

    const expire = useSessionExpiry();

    useEffect(() => onUnauthorized(expire), [expire]);

    if (session.isPending) return null;

    if (session.data) return children;

    return <SignInScreen unreachable={session.isError} />;
}
