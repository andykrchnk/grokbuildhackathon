import { useEffect, useRef, useState } from 'react';

import type { ConnectionStatus, ProviderId } from '@repo/types';
import { env } from '@/shared/config/env';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog';

import { closeProviderDialog, useProviderDialog } from '../model/dialog';
import { useConnection } from '../model/connection';
import { optionOf, tellsProblem } from '../model/problems';
import { currentName, formTitle } from '../model/words';

import { ConnectionNotice } from './ProviderProblem';
import { CurrentProvider } from './CurrentProvider';
import { ProviderDetails } from './ProviderDetails';
import { ProviderPicker } from './ProviderPicker';

function DialogBody({ status, offline, start }: { status: ConnectionStatus; offline: boolean; start?: ProviderId }) {

    const [view, setView] = useState(start);

    const [from, setFrom] = useState<ProviderId>();

    const [connected, setConnected] = useState(false);

    const top = useRef<HTMLDivElement>(null);

    const option = optionOf(status.options, view);

    const open = (id: ProviderId | undefined) => {

        setConnected(false);
        setView(id);
    };

    // What was just connected stands at the top, so the reading goes on there.
    useEffect(() => {

        if (connected) top.current?.focus();
    }, [connected]);

    return (
        <>
            <DialogHeader className="mb-0 shrink-0 px-6 pt-6 pr-14 pb-4">
                <DialogTitle>{option ? formTitle(option) : 'AI provider'}</DialogTitle>
                <DialogDescription className="text-pretty">{option ? option.detail : 'The AI model that works on your designs.'}</DialogDescription>
            </DialogHeader>
            <div ref={top} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 outline-none">
                <div key={view ?? 'all'} className="reveal-product-subtle">
                    {option ? (
                        <ProviderDetails
                            status={status}
                            option={option}
                            onConnected={() => {

                                open(undefined);
                                setFrom(undefined);
                                setConnected(true);
                            }}
                            onBack={() => {

                                setFrom(view);
                                open(undefined);
                            }}
                        />
                    ) : (
                        <div className="flex flex-col gap-6">
                            <CurrentProvider status={status} onEdit={() => open(status.provider)} />
                            {/* Its buttons lead to what is on this page already. */}
                            {(offline || tellsProblem(status)) && (
                                <ConnectionNotice onEdit={() => open(status.provider)} onChoose={() => top.current?.querySelector<HTMLElement>('[data-provider]')?.focus()} />
                            )}
                            <ProviderPicker status={status} from={from} onOpen={open} onConnected={() => setConnected(true)} />
                            {status.place === 'computer' && (
                                <p className={cn('text-muted-foreground', typeClass('caption'))}>{env.VITE_APP_NAME} runs on this computer, so this choice applies here only.</p>
                            )}
                        </div>
                    )}
                </div>
                <span role="status" className="sr-only">
                    {connected ? 'Connected to ' + currentName(status) : ''}
                </span>
            </div>
        </>
    );
}

/** Shows what the design agent runs on and changes it. Mounted once; `openProviderDialog` opens it from anywhere. */
export function ProviderDialog() {

    const { open, provider, visit } = useProviderDialog();

    const { status, offline } = useConnection();

    return (
        <Dialog open={open} onOpenChange={(next) => !next && closeProviderDialog()}>
            {/* At a fixed distance from the top: the steps differ in height, and the title should not jump. */}
            <DialogContent size="lg" position="top" className="flex max-h-[calc(88dvh-1rem)] flex-col overflow-hidden p-0">
                {status ? (
                    <DialogBody key={visit} status={status} offline={offline} start={provider} />
                ) : (
                    <div className="flex flex-col gap-4 p-6">
                        <DialogTitle>AI provider</DialogTitle>
                        <ConnectionNotice />
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
