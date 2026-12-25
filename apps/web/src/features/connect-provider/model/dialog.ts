import { create } from 'zustand';

import type { ConnectionStatus, ProviderId } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { optionOf } from './problems.ts';

export interface ProviderDialogOptions {
    /** One more AI for agents of a team. The one in use stays. */
    team?: true;
    /** Called once with the provider that was connected, or picked because it is connected already. */
    onConnected?: (provider: ProviderId) => void;
}

interface ProviderDialogState extends ProviderDialogOptions {
    open: boolean;
    /** Goes straight to the settings of one provider. */
    provider?: ProviderId;
    /** A new number for every opening, so each one starts fresh. */
    visit: number;
    /** The last sign-in that began here, and whether it was for a team. It can go on after the window is closed. */
    signIn?: { provider: ProviderId; team: boolean };
}

/** One dialog for the whole app. Whatever reports a problem with the provider can open it. */
export const useProviderDialog = create<ProviderDialogState>(() => ({ open: false, visit: 0 }));

export function openProviderDialog(provider?: ProviderId, { team, onConnected }: ProviderDialogOptions = {}) {

    useProviderDialog.setState(({ visit }) => ({ open: true, provider, team, onConnected, visit: visit + 1 }));
}

export function rememberSignIn(provider: ProviderId, team: boolean) {

    useProviderDialog.setState({ signIn: { provider, team } });
}

/** How to open the window where a sign-in goes on. One that was started for a team must not change the provider in use at the end. */
export function goesOnWith(provider: ProviderId, status: Pick<ConnectionStatus, 'provider' | 'ready' | 'options'>): Pick<ProviderDialogOptions, 'team'> {

    if (!status.provider || status.provider === provider || !optionOf(status.options, provider)?.teams) return {};

    const { signIn } = useProviderDialog.getState();

    // After a reload nobody knows any more. Then what works stays in use, and one can still switch.
    const team = signIn?.provider === provider ? signIn.team : status.ready;

    return team ? { team } : {};
}

/** Closes the window of one visit because its provider is connected, and tells whoever opened it. A window that was closed or opened anew meanwhile is left alone. */
export function finishProviderDialog(provider: ProviderId, visit: number) {

    const { open, visit: current, onConnected } = useProviderDialog.getState();

    if (!open || visit !== current) return;
    closeProviderDialog();
    onConnected?.(provider);
}

/** `team` stays until the next opening, so the window does not turn into another one while it fades out. */
export function closeProviderDialog() {

    useProviderDialog.setState({ open: false, onConnected: undefined });
}
