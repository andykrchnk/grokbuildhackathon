import { useConnectionGate } from '../model/connection';

import { Onboarding } from './Onboarding';
import { ProviderDialog } from './ProviderDialog';

import type { ReactNode } from 'react';

interface ConnectionGateProps {
    /** The username of whoever is signed in. "Not now" is remembered for them alone. */
    person?: string;
    /** Their account menu, for the page that shows before the app. */
    account?: ReactNode;
    children: ReactNode;
}

/** Asks for an AI provider before the app opens for the first time. */
export function ConnectionGate({ person, account, children }: ConnectionGateProps) {

    const { gate, status, later } = useConnectionGate(person);

    if (gate === 'wait') return null;

    if (gate === 'choose' && status) return <Onboarding status={status} account={account} onLater={later} />;

    return (
        <>
            {children}
            <ProviderDialog />
        </>
    );
}
