import { create } from 'zustand';

import type { Assembly, DesignPreview } from '@repo/types';

export type Part = Assembly['groups'][number]['components'][number]['id'];
interface AssemblyState {
    model: DesignPreview | null;
    display: (model: DesignPreview | null) => void;
    selected: Part | null;
    hidden: Part[];
    select: (id: Part | null) => void;
    toggle: (id: Part) => void;
}
export const useAssembly = create<AssemblyState>((set) => ({
    model: null,
    display: (model) =>
        set((state) => {

            if (!model || !state.model) return { model, selected: null, hidden: [] };

            const ids = new Set(model.parts.map((part) => part.id));

            return { model, selected: state.selected && ids.has(state.selected) ? state.selected : null, hidden: state.hidden.filter((id) => ids.has(id)) };
        }),
    selected: null,
    hidden: [],
    select: (selected) => set((state) => ({ selected, hidden: state.hidden.filter((id) => id !== selected) })),
    toggle: (id) =>
        set(({ hidden, selected }) => ({ hidden: hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id], selected: selected === id ? null : selected })),
}));
