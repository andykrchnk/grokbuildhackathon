import { useId } from 'react';

import type { ConnectionStatus, OtherConnection, ProviderId, ProviderOption } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect, useServerProvider } from '../model/connection';
import { reconnect } from '../model/form';
import { hasForm, optionOf, otherBadge, ownOthers, serverOther } from '../model/problems';
import { aboutOthers, afterRemovingOther, modelInUse, otherOwnership, problemText, removeLabel, switchLabel } from '../model/words';

import { ConnectionEntry } from './ConnectionEntry';
import { ProviderProblem } from './ProviderProblem';

interface OtherProviderProps {
    other: OtherConnection;
    option: ProviderOption;
    status: ConnectionStatus;
    onEdit: () => void;
    onRemoved: () => void;
    onConnected: () => void;
}

function OtherProvider({ other, option, status, onEdit, onRemoved, onConnected }: OtherProviderProps) {

    const { connect, connecting, problem, failure } = useConnect(onConnected);

    const editable = hasForm(option);

    return (
        <li className="flex flex-col gap-3">
            <ConnectionEntry
                name={option.name}
                heading="h3"
                badge={otherBadge(other)}
                facts={modelInUse({ ...other, options: status.options })}
                problem={other.problem && problemText(other.problem)}
                owner={otherOwnership(other, status)}
                busy={connecting}
                removal={{ provider: other.provider, question: afterRemovingOther(option), confirm: removeLabel(other), onRemoved }}
                actions={
                    <>
                        <Button variant="secondary" size="compact" loading={connecting} onClick={() => connect(reconnect(other, option))}>
                            {switchLabel(option)}
                        </Button>
                        {(editable || !other.ready) && (
                            <Button
                                variant="ghost"
                                size="compact"
                                disabled={connecting}
                                aria-label={(editable ? 'Change model or key of ' : 'Fix it: ') + option.name}
                                onClick={onEdit}
                            >
                                {editable ? 'Change model or key' : 'Fix it'}
                            </Button>
                        )}
                    </>
                }
            />
            {problem && <ProviderProblem problem={problem} place={status.place} />}
            {failure && <FieldError errors={[{ message: failure }]} />}
        </li>
    );
}

interface ServerProviderProps {
    other: OtherConnection;
    option: ProviderOption;
    status: ConnectionStatus;
    onChosen: () => void;
}

/** What the server brings. Nothing of it is the user's to change, but it is there to go back to. */
function ServerProvider({ other, option, status, onChosen }: ServerProviderProps) {

    const { choose, choosing, failure } = useServerProvider(onChosen);

    return (
        <li className="flex flex-col gap-3">
            <ConnectionEntry
                name={option.name}
                heading="h3"
                badge={otherBadge(other)}
                facts={modelInUse({ ...other, options: status.options })}
                problem={other.problem && problemText(other.problem)}
                owner={otherOwnership(other, status)}
                actions={
                    <Button variant="secondary" size="compact" loading={choosing} onClick={choose}>
                        {switchLabel(option)}
                    </Button>
                }
            />
            {failure && <FieldError errors={[{ message: failure }]} />}
        </li>
    );
}

interface OtherProvidersProps {
    status: ConnectionStatus;
    /** Opens what one of them needs, which leaves the one in use as it is where it can. */
    onEdit: (option: ProviderOption) => void;
    /** One of them is gone, and the button that removed it too. */
    onRemoved: () => void;
    /** One of them is in use now. */
    onConnected: (id: ProviderId) => void;
}

/** What is connected beside the provider in use, for agents of a team and to switch to. The one that the server brings comes last. */
export function OtherProviders({ status, onEdit, onRemoved, onConnected }: OtherProvidersProps) {

    const heading = useId();

    const others = ownOthers(status);

    const shared = serverOther(status);

    const sharedOption = optionOf(status.options, shared?.provider);

    if (!others.length && !(shared && sharedOption)) return null;

    return (
        <section aria-labelledby={heading} className="flex flex-col gap-4 border-b border-border pb-5">
            <div className="flex flex-col gap-1">
                <h2 id={heading} className={cn('text-muted-foreground', typeClass('caption'))}>
                    Also connected
                </h2>
                <p className={cn('text-pretty text-muted-foreground', typeClass('body'))}>{aboutOthers(status)}</p>
            </div>
            <ul className="flex flex-col gap-5">
                {others.map((other) => {

                    const option = optionOf(status.options, other.provider);

                    return (
                        option && (
                            <OtherProvider
                                key={other.provider}
                                other={other}
                                option={option}
                                status={status}
                                onEdit={() => onEdit(option)}
                                onRemoved={onRemoved}
                                onConnected={() => onConnected(other.provider)}
                            />
                        )
                    );
                })}
                {shared && sharedOption && <ServerProvider other={shared} option={sharedOption} status={status} onChosen={() => onConnected(shared.provider)} />}
            </ul>
        </section>
    );
}
