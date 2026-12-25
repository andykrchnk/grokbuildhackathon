import { useEffect, useRef, useState } from 'react';

import type { ConnectionStatus, ProviderId } from '@repo/types';
import { env } from '@/shared/config/env';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog';

import { closeProviderDialog, finishProviderDialog, useProviderDialog } from '../model/dialog';
import { useConnection } from '../model/connection';
import { teamOptions } from '../model/groups';
import { optionOf, tellsProblem } from '../model/problems';
import { beforeJoining, formTitle } from '../model/words';

import { ConnectionNotice } from './ProviderProblem';
import { CurrentProvider } from './CurrentProvider';
import { OtherProviders } from './OtherProviders';
import { ProviderDetails } from './ProviderDetails';
import { ProviderPicker } from './ProviderPicker';

const TEAM_TITLE = 'Connect another AI';

/** What one provider needs. `team`: whatever is done there leaves the provider in use as it is. */
interface View {
    provider: ProviderId;
    team: boolean;
}

interface DialogBodyProps {
    status: ConnectionStatus;
    offline: boolean;
    start?: ProviderId;
    /** Connects one more AI for agents of a team, and is done with that. */
    team: boolean;
    visit: number;
}

function DialogBody({ status, offline, start, team, visit }: DialogBodyProps) {

    const [view, setView] = useState<View | undefined>(start && { provider: start, team });

    const [from, setFrom] = useState<ProviderId>();

    const [connected, setConnected] = useState<ProviderId>();

    const top = useRef<HTMLDivElement>(null);

    const option = optionOf(team ? teamOptions(status) : status.options, view?.provider);

    const open = (next: View | undefined) => {

        setConnected(undefined);
        setView(next);
    };

    const choose = (provider: ProviderId) => open({ provider, team });

    const editCurrent = () => status.provider && open({ provider: status.provider, team: false });

    const finish = (provider: ProviderId) => {

        if (team) return finishProviderDialog(provider, visit);
        setView(undefined);
        setFrom(undefined);
        setConnected(provider);
    };

    // Keeps the place on the page. The keyboard goes on from here.
    const focusPage = () => top.current?.focus({ preventScroll: true });

    // What was just connected stands at the top, so the reading goes on there.
    useEffect(() => {

        if (connected) top.current?.focus();
    }, [connected]);

    const title = option ? formTitle(option) : team ? TEAM_TITLE : 'AI provider';

    const description = option ? option.detail : team ? beforeJoining(status) : 'The AI model that works on your designs.';

    return (
        <>
            <DialogHeader className="mb-0 shrink-0 px-6 pt-6 pr-14 pb-4">
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription className="text-pretty">{description}</DialogDescription>
            </DialogHeader>
            <div ref={top} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 outline-none">
                <div key={option ? option.id : 'all'} className="reveal-product-subtle">
                    {option ? (
                        <ProviderDetails
                            status={status}
                            option={option}
                            team={view?.team}
                            onConnected={() => finish(option.id)}
                            onBack={() => {

                                setFrom(option.id);
                                open(undefined);
                            }}
                        />
                    ) : team ? (
                        <div className="flex flex-col gap-6">
                            {offline && <ConnectionNotice />}
                            <ProviderPicker status={status} team from={from} onOpen={choose} onConnected={finish} />
                        </div>
                    ) : (
                        <div className="flex flex-col gap-6">
                            <CurrentProvider status={status} onEdit={editCurrent} onRemoved={focusPage} />
                            {/* Its buttons lead to what is on this page already. */}
                            {(offline || tellsProblem(status)) && (
                                <ConnectionNotice onEdit={editCurrent} onChoose={() => top.current?.querySelector<HTMLElement>('[data-provider]')?.focus()} />
                            )}
                            <OtherProviders status={status} onEdit={({ id, teams = false }) => open({ provider: id, team: teams })} onRemoved={focusPage} onConnected={finish} />
                            <ProviderPicker status={status} from={from} onOpen={choose} onConnected={finish} />
                            {status.place === 'computer' && (
                                <p className={cn('text-muted-foreground', typeClass('caption'))}>{env.VITE_APP_NAME} runs on this computer, so this choice applies here only.</p>
                            )}
                        </div>
                    )}
                </div>
                <span role="status" className="sr-only">
                    {connected ? 'Connected to ' + optionOf(status.options, connected)?.name : ''}
                </span>
            </div>
        </>
    );
}

/** Shows what the design agent runs on and changes it, or connects one more AI for a team. Mounted once; `openProviderDialog` opens it from anywhere, also from another dialog. */
export function ProviderDialog() {

    const { open, provider, team = false, visit } = useProviderDialog();

    const { status, offline } = useConnection();

    return (
        <Dialog open={open} onOpenChange={(next) => !next && closeProviderDialog()}>
            {/* At a fixed distance from the top: the steps differ in height, and the title should not jump. */}
            <DialogContent size="lg" position="top" className="flex max-h-[calc(88dvh-1rem)] flex-col overflow-hidden p-0">
                {status ? (
                    <DialogBody key={visit} status={status} offline={offline} start={provider} team={team} visit={visit} />
                ) : (
                    <div className="flex flex-col gap-4 p-6">
                        <DialogTitle>{team ? TEAM_TITLE : 'AI provider'}</DialogTitle>
                        <ConnectionNotice />
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
