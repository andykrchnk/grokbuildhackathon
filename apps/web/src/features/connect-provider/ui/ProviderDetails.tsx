import type { ConnectionStatus, ProviderOption } from '@repo/types';
import { Button } from '@/shared/ui/button';

import { hasForm } from '../model/problems';

import { ProviderForm } from './ProviderForm';
import { ToolPanel } from './ToolPanel';

interface ProviderDetailsProps {
    status: ConnectionStatus;
    option: ProviderOption;
    /** Connects it for agents of a team, so the provider in use stays. */
    team?: boolean;
    onConnected: () => void;
    onBack: () => void;
}

/** What one provider needs to be connected. The name stands in the title above it. */
export function ProviderDetails({ status, option, team, onConnected, onBack }: ProviderDetailsProps) {

    if (hasForm(option)) return <ProviderForm status={status} option={option} team={team} onConnected={onConnected} onBack={onBack} />;

    return (
        <ToolPanel status={status} option={option} team={team} titled={false} focus onConnected={onConnected}>
            <Button variant="ghost" onClick={onBack}>
                Back
            </Button>
        </ToolPanel>
    );
}
