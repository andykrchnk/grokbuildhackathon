import { create } from 'zustand';

import type { ProviderId } from '@repo/types';

interface ProviderDialogState {
    open: boolean;
    /** Goes straight to the settings of one provider. */
    provider?: ProviderId;
    /** A new number for every opening, so each one starts fresh. */
    visit: number;
}

/** One dialog for the whole app. Whatever reports a problem with the provider can open it. */
export const useProviderDialog = create<ProviderDialogState>(() => ({ open: false, visit: 0 }));

export function openProviderDialog(provider?: ProviderId) {

    useProviderDialog.setState(({ visit }) => ({ open: true, provider, visit: visit + 1 }));
}

export function closeProviderDialog() {

    useProviderDialog.setState({ open: false });
}
