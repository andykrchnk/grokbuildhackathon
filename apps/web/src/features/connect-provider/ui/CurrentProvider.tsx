import type { ConnectionStatus } from '@repo/types';
import { Button } from '@/shared/ui/button';

import { closeProviderDialog } from '../model/dialog';
import { currentBadge, hasForm, optionOf } from '../model/problems';
import { afterRemoving, currentName, modelInUse, ownership, removeLabel } from '../model/words';

import { ConnectionEntry } from './ConnectionEntry';

interface CurrentProviderProps {
    status: ConnectionStatus;
    onEdit: () => void;
    /** It is gone, and the button that removed it too. */
    onRemoved: () => void;
}

/** What the design agent runs on now, and how to change or remove it. */
export function CurrentProvider({ status, onEdit, onRemoved }: CurrentProviderProps) {

    const name = currentName(status);

    if (!name) return null;

    const own = status.source === 'own';

    // Whoever runs the server set up its provider.
    const editable = own && hasForm(optionOf(status.options, status.provider));

    return (
        <section aria-label="In use" className="border-b border-border pb-5">
            <ConnectionEntry
                key={status.source + ' ' + status.provider}
                name={name}
                badge={currentBadge(status)}
                facts={modelInUse(status)}
                owner={ownership(status)}
                removal={
                    own
                        ? {
                              // Named, so a second try after a lost answer cannot remove the one that took its place.
                              provider: status.provider,
                              question: afterRemoving(status),
                              confirm: removeLabel(status),
                              // The page that asks for a provider takes over.
                              onRemoved: ({ chosen, place }) => {

                                  if (!chosen && place === 'computer') closeProviderDialog();
                                  else onRemoved();
                              },
                          }
                        : undefined
                }
                actions={
                    editable && (
                        <Button variant="secondary" size="compact" onClick={onEdit}>
                            Change model or key
                        </Button>
                    )
                }
            />
        </section>
    );
}
