import { create } from 'zustand';

import type { Assembly, DesignPreview, SketchPart } from '@repo/types';

export type Part = Assembly['groups'][number]['components'][number]['id'];
export type AssemblyView = DesignPreview | { assembly: Assembly; parts: (SketchPart & { motion?: never })[]; revision?: never; iterationId?: never; joints?: never; sketch: true };

/** What the history knows a saved model by; a sketch or a draft has nothing yet. */
export function savedId(model: AssemblyView | null) {

    return model?.iterationId ?? model?.revision;
}

interface AssemblyState {
    sketch: (part: SketchPart) => void;
    model: AssemblyView | null;
    latest: DesignPreview | null;
    inspect: (model: DesignPreview) => void;
    display: (model: DesignPreview | null) => void;
    selected: Part | null;
    hidden: Part[];
    select: (id: Part | null) => void;
    toggle: (id: Part) => void;
}
export const useAssembly = create<AssemblyState>((set) => ({
    model: null,
    sketch: (part) =>
        set(({ model }) => {

            if (model && !('sketch' in model)) return {};

            const parts = new Map(model?.parts.map((p) => [p.id, p]));

            parts.set(part.id, part);

            const components = Array.from(parts.values(), ({ id, name }) => ({ id, name, material: 'Sketch' }));

            return { model: { sketch: true, parts: Array.from(parts.values()), assembly: { name: 'Design preview', groups: [{ name: 'Parts', components }] } } };
        }),
    latest: null,
    inspect: (model) => set({ model, selected: null, hidden: [] }),
    display: (model) =>
        set((state) => {

            if (!model || !state.model) return { model, latest: model, selected: null, hidden: [] };

            const ids = new Set(model.parts.map((part) => part.id));

            return { model, latest: model, selected: state.selected && ids.has(state.selected) ? state.selected : null, hidden: state.hidden.filter((id) => ids.has(id)) };
        }),
    selected: null,
    hidden: [],
    select: (selected) => set((state) => ({ selected, hidden: state.hidden.filter((id) => id !== selected) })),
    toggle: (id) =>
        set(({ hidden, selected }) => ({ hidden: hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id], selected: selected === id ? null : selected })),
}));
