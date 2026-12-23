import { useEffect, useRef, useState } from 'react';

import type { ConnectionStatus } from '@repo/types';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';

import { closeProviderDialog } from '../model/dialog';
import { describeFailure, useRemoveConnection } from '../model/connection';
import { hasForm, optionOf } from '../model/problems';
import { afterRemoving, currentName, ownership } from '../model/words';

/** What the design agent runs on now, and how to change or remove it. */
export function CurrentProvider({ status, onEdit }: { status: ConnectionStatus; onEdit: () => void }) {

    const [asking, setAsking] = useState(false);

    const remove = useRemoveConnection();

    const removeRef = useRef<HTMLButtonElement>(null);

    const asked = useRef(false);

    // Cancel puts the focus back on the button that asked.
    useEffect(() => {

        if (!asking && asked.current) removeRef.current?.focus();
        asked.current = asking;
    }, [asking]);

    const name = currentName(status);

    if (!name) return null;

    const own = status.source === 'own';

    const editable = hasForm(optionOf(status.options, status.provider));

    const facts = [status.model, status.baseUrl].filter(Boolean).join(' at ');

    return (
        <section aria-label="In use" className="flex flex-col gap-3 border-b border-border pb-5">
            <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        {name}
                    </h2>
                    <Badge variant="dot" size="compact" color={status.ready ? 'green' : 'amber'}>
                        {status.ready ? 'In use' : 'Needs attention'}
                    </Badge>
                </div>
                {facts && <p className={cn('break-words text-foreground', typeClass('body'))}>{facts}</p>}
                {/* The question takes the place of the line, so the buttons stay where they are. */}
                <p role={asking ? 'alert' : undefined} className={cn('min-h-[2lh] text-pretty text-muted-foreground sm:min-h-[1lh]', typeClass('body'))}>
                    {remove.error ? describeFailure(remove.error) : asking ? afterRemoving(status) : ownership(status)}
                </p>
            </div>
            {own && (
                // The key makes new buttons for the question. Else React turns Remove into the button that
                // confirms, with the keyboard still on it, and a second Enter removes the key.
                <div key={asking ? 'question' : 'actions'} className="flex flex-wrap items-center gap-2">
                    {asking ? (
                        <>
                            <Button variant="ghost" size="compact" autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="destructive"
                                size="compact"
                                loading={remove.isPending}
                                onClick={() =>
                                    remove.mutate(undefined, {
                                        onSuccess: ({ chosen, place }) => {

                                            setAsking(false);

                                            // The page that asks for a provider takes over.
                                            if (!chosen && place === 'computer') closeProviderDialog();
                                        },
                                    })
                                }
                            >
                                {status.keyEnding ? 'Remove the key' : 'Stop using it'}
                            </Button>
                        </>
                    ) : (
                        <>
                            {editable && (
                                <Button variant="secondary" size="compact" onClick={onEdit}>
                                    Change model or key
                                </Button>
                            )}
                            <Button
                                ref={removeRef}
                                variant={editable ? 'ghost' : 'secondary'}
                                size="compact"
                                onClick={() => {

                                    remove.reset();
                                    setAsking(true);
                                }}
                            >
                                Remove
                            </Button>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
