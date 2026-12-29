import { createFileRoute, Navigate } from '@tanstack/react-router';

import { SignInGate } from '@/features/sign-in';
import { env } from '@/shared/config/env';

export const Route = createFileRoute('/sign-in')({
    head: () => ({ meta: [{ title: 'Sign in · ' + env.VITE_APP_NAME }] }),
    component: SignInPage,
});

/** The way from the landing page into the app. This address opens the app for everybody, while the start page shows visitors the landing page. */
function SignInPage() {

    return (
        <SignInGate>
            <Navigate to="/" replace />
        </SignInGate>
    );
}
