import { useConnectionGate } from '../model/connection';

import { Onboarding } from './Onboarding';
import { ProviderDialog } from './ProviderDialog';

import type { ReactNode } from 'react';

/** Asks for an AI provider before the app opens for the first time on somebody's own computer. */
export function ConnectionGate({ children }: { children: ReactNode }) {

    const { gate, status } = useConnectionGate();

    if (gate === 'wait') return null;

    if (gate === 'choose' && status) return <Onboarding status={status} />;

    return (
        <>
            {children}
            <ProviderDialog />
        </>
    );
}
