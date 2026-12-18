import { create } from 'zustand';

import type { Assembly, ExperimentInput } from '@repo/types';

export const driveExperiment = {
    task: { requirements: 'Design a lightweight 2:1 reducer on a single plate.' },
    environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
    objectives: [{ id: 'reduction', metric: 'reductionRatio', operator: 'atLeast', target: 2, unit: '1' }],
} satisfies ExperimentInput;
export const driveSummary = 'The 16-tooth pinion drives a 32-tooth gear. The output turns at half the input speed in the opposite direction.';

export const drive = {
    name: 'Spur gear assembly',
    groups: [
        {
            name: 'Gear train',
            components: [
                { id: 'pinion', name: 'Drive pinion', material: 'Anodized aluminum' },
                { id: 'wheel', name: 'Driven gear', material: 'Stainless steel' },
            ],
        },
        {
            name: 'Shafts',
            components: [
                { id: 'input', name: 'Input shaft', material: 'Steel' },
                { id: 'output', name: 'Output shaft', material: 'Steel' },
            ],
        },
        {
            name: 'Housing',
            components: [
                { id: 'plate', name: 'Base plate', material: 'Aluminum' },
                { id: 'bearings', name: 'Bearing seats', material: 'Steel' },
                { id: 'bolts', name: 'Mounting bolts', material: 'Alloy steel' },
            ],
        },
    ],
} as const satisfies Assembly;
export type Part = (typeof drive.groups)[number]['components'][number]['id'];
export const parts = drive.groups.flatMap((group) => [...group.components]);
interface AssemblyState {
    selected: Part | null;
    hidden: Part[];
    select: (id: Part | null) => void;
    toggle: (id: Part) => void;
}
export const useAssembly = create<AssemblyState>((set) => ({
    selected: null,
    hidden: [],
    select: (selected) => set((state) => ({ selected, hidden: state.hidden.filter((id) => id !== selected) })),
    toggle: (id) =>
        set(({ hidden, selected }) => ({ hidden: hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id], selected: selected === id ? null : selected })),
}));
