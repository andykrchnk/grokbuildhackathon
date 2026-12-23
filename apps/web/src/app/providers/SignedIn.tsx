import { ConnectionGate } from '@/features/connect-provider';
import { AccountMenu, SignInGate, useAccount } from '@/features/sign-in';

import type { ReactNode } from 'react';

function Connected({ children }: { children: ReactNode }) {

    return (
        <ConnectionGate person={useAccount()?.username} account={<AccountMenu />}>
            {children}
        </ConnectionGate>
    );
}

/** What a page of the app needs before it opens: somebody who is signed in, and their choice of an AI. Pages for everybody do without it. */
export function SignedIn({ children }: { children: ReactNode }) {

    return (
        <SignInGate>
            <Connected>{children}</Connected>
        </SignInGate>
    );
}
