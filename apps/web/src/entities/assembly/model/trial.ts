import { create } from 'zustand';

import type { Material } from '@repo/types';

interface TrialState {
    partId: string | null;
    material: Material | null;
    /** Shows a material on a part before it is saved. */
    show: (partId: string, material: Material) => void;
    clear: () => void;
}

/** The material being tried in the picker. The viewport draws it on the part right away. */
export const useMaterialTrial = create<TrialState>((set) => ({
    partId: null,
    material: null,
    show: (partId, material) => set({ partId, material }),
    clear: () => set((state) => (state.partId ? { partId: null, material: null } : state)),
}));
