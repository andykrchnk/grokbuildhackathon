import { useEffect, useRef, useState, type ReactNode } from 'react';

import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';

import { describeFailure, useRemoveConnection, type RemoveOptions } from '../model/connection';

import type { StateBadge } from '../model/problems';

interface Removal extends RemoveOptions {
    /** What it leads to, said before it happens. */
    question: string;
    confirm: string;
}

interface ConnectionEntryProps {
    name: string;
    /** Its place among the headings around it. */
    heading?: 'h2' | 'h3';
    badge: StateBadge;
    /** The model, and the address of an own server. */
    facts?: string;
    problem?: string;
    /** Whose connection it is. */
    owner: string;
    /** Absent for what the user cannot remove. */
    removal?: Removal;
    /** Something else is on its way with it. */
    busy?: boolean;
    /** What else can be done with it. Stands before Remove. */
    actions?: ReactNode;
}

/** One connected provider: what runs on it, whose it is, and the way to remove it, which asks first. Needs a key of its own, because it goes with its connection. */
export function ConnectionEntry({ name, heading: Heading = 'h2', badge, facts, problem, owner, removal, busy, actions }: ConnectionEntryProps) {

    const [asking, setAsking] = useState(false);

    const remove = useRemoveConnection(removal);

    const removeRef = useRef<HTMLButtonElement>(null);

    const asked = useRef(false);

    // Cancel puts the focus back on the button that asked.
    useEffect(() => {

        if (!asking && asked.current) removeRef.current?.focus();
        asked.current = asking;
    }, [asking]);

    return (
        <div className="flex flex-col gap-3">
            <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Heading className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        {name}
                    </Heading>
                    <Badge variant="dot" size="compact" color={badge.color}>
                        {badge.label}
                    </Badge>
                </div>
                {facts && <p className={cn('break-words text-foreground', typeClass('body'))}>{facts}</p>}
                {problem && <p className={cn('text-pretty break-words text-foreground', typeClass('body'))}>{problem}</p>}
                {/* The question takes the place of the line, so the buttons stay where they are. */}
                <p role={asking ? 'alert' : undefined} className={cn('min-h-[2lh] text-pretty text-muted-foreground sm:min-h-[1lh]', typeClass('body'))}>
                    {remove.error ? describeFailure(remove.error) : asking ? removal?.question : owner}
                </p>
            </div>
            {(removal || actions) && (
                // The key makes new buttons for the question. Else React turns Remove into the button that
                // confirms, with the keyboard still on it, and a second Enter removes the key.
                <div key={asking ? 'question' : 'actions'} className="flex flex-wrap items-center gap-2">
                    {asking ? (
                        <>
                            <Button variant="ghost" size="compact" autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>
                                Cancel
                            </Button>
                            <Button variant="destructive" size="compact" loading={remove.isPending} onClick={() => remove.mutate()}>
                                {removal?.confirm}
                            </Button>
                        </>
                    ) : (
                        <>
                            {actions}
                            {removal && (
                                <Button
                                    ref={removeRef}
                                    variant={actions ? 'ghost' : 'secondary'}
                                    size="compact"
                                    disabled={busy}
                                    aria-label={'Remove ' + name}
                                    onClick={() => {

                                        remove.reset();
                                        setAsking(true);
                                    }}
                                >
                                    Remove
                                </Button>
                            )}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
