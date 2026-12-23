import { useState } from 'react';

import type { ConnectionStatus, ProviderId } from '@repo/types';
import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

import { useConnection } from '../model/connection';
import { optionOf } from '../model/problems';
import { formTitle } from '../model/words';

import { ProviderDetails } from './ProviderDetails';
import { ProviderPicker } from './ProviderPicker';
import { ConnectionNotice } from './ProviderProblem';

/**
 * The first screen on somebody's own computer: what this is, and which AI works on the
 * designs. It goes away by itself as soon as one is connected.
 */
export function Onboarding({ status }: { status: ConnectionStatus }) {

    const [view, setView] = useState<ProviderId>();

    const [from, setFrom] = useState<ProviderId>();

    const { offline } = useConnection();

    const option = optionOf(status.options, view);

    const back = () => {

        setFrom(view);
        setView(undefined);
    };

    return (
        <main className="min-h-dvh bg-background px-6 text-foreground">
            {/* From the top instead of centered, so a longer step does not move the title. */}
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 pt-14 pb-16 sm:pt-[12dvh]">
                <header className="flex flex-col gap-3">
                    <BrandMark size={24} className="text-foreground" label={env.VITE_APP_NAME} />
                    <h1 className={cn('text-balance', typeClass('display'))}>{option ? formTitle(option) : 'Choose the AI for your designs'}</h1>
                    <p className={cn('min-h-[2lh] max-w-xl text-pretty text-muted-foreground', typeClass('subtitle'))}>
                        {option ? option.detail : env.VITE_APP_NAME + ' turns a sentence into a mechanical design. The AI models the parts, simulates them and refines them in 3D.'}
                    </p>
                </header>
                {/* What is missing is the page itself; only a server that is away has to be told. */}
                {offline && <ConnectionNotice />}
                <div key={view ?? 'all'} className="reveal-product-subtle">
                    {option ? (
                        <div className="max-w-md">
                            {/* Nothing to do once connected: the status opens the app. */}
                            <ProviderDetails status={status} option={option} onConnected={() => undefined} onBack={back} />
                        </div>
                    ) : (
                        <ProviderPicker status={status} from={from} onOpen={setView} />
                    )}
                </div>
            </div>
        </main>
    );
}
