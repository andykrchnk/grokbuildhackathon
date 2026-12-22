import { create } from 'zustand';

import type { Hold, Load, StressRun, StressTest, Vector3 } from '@repo/types';

import { sameCalculation } from './marks.ts';

import type { StressUnits } from './units.ts';

/** What the colours stand for: MPa up to the peak, the share of the material's strength, or how far a point moves. */
export type StressColor = 'stress' | 'safety' | 'deflection';

/** What the next click on the part does: adds a mark, or moves the one with this ID. */
export interface Placing {
    type: 'hold' | 'load';
    id?: string;
}

interface StressState {
    /** Whether the stress test covers the model. */
    isOpen: boolean;
    /** The setup on screen. The part it names shows its marks; the other parts step back. */
    draft: StressTest | null;
    /** Its last answer. */
    run: StressRun | null;
    isRunning: boolean;
    color: StressColor;
    /** Multiple of the set loads that the figures and colours show. */
    times: number;
    /** Exaggerates the bending so that it can be seen. */
    isBending: boolean;
    /** Lets the part bend back and forth. */
    isSwinging: boolean;
    units: StressUnits;
    placing: Placing | null;
    /** The mark picked in the viewer or the panel. */
    picked: string | null;
    open: () => void;
    close: () => void;
    /** Shows another setup, with its answer if there is one. */
    show: (draft: StressTest | null, run?: StressRun | null) => void;
    change: (change: Partial<StressTest>) => void;
    changeMark: (id: string, change: Partial<Hold> | Partial<Load>) => void;
    removeMark: (id: string) => void;
    /** Takes the click that `placing` waits for. The point is in mm in the part's own frame. */
    place: (at: Vector3, normal: Vector3) => void;
    /** Settings of the view that need no calculation. */
    set: (view: Partial<Pick<StressState, 'color' | 'times' | 'isBending' | 'isSwinging' | 'units' | 'placing' | 'picked' | 'isRunning'>>) => void;
}

const UNITS = 'axial.stress.units';

function readUnits(): StressUnits {

    try {

        const stored = localStorage.getItem(UNITS);

        return stored === 'kilograms' || stored === 'imperial' ? stored : 'newtons';
    } catch {

        return 'newtons';
    }
}

/** Newtons that a new load starts with. */
const PUSH = 50;

const round = ({ x, y, z }: Vector3, by = 1): Vector3 => {

    const [a, b, c] = [x, y, z].map((value) => Number((value * by).toFixed(3)) + 0);

    return { x: a, y: b, z: c };
};

function freeId(prefix: string, marks: { id: string }[]) {

    let number = marks.length + 1;

    while (marks.some(({ id }) => id === prefix + number)) number++;

    return prefix + number;
}

const fresh = { times: 1, placing: null, picked: null, isRunning: false, isSwinging: false };

export const useStress = create<StressState>((set) => ({
    isOpen: false,
    draft: null,
    run: null,
    color: 'stress',
    isBending: true,
    units: readUnits(),
    ...fresh,
    open: () => set({ isOpen: true }),
    close: () => set({ isOpen: false, ...fresh }),
    show: (draft, run = null) => set({ draft, run, ...fresh }),
    change: (change) => set(({ draft }) => (draft ? { draft: { ...draft, ...change } } : {})),
    changeMark: (id, change) =>
        set(({ draft }) => {

            if (!draft) return {};

            const edit = <T extends { id: string }>(marks: T[]) => marks.map((mark) => (mark.id === id ? { ...mark, ...change } : mark));

            return { draft: { ...draft, holds: edit(draft.holds), loads: edit(draft.loads) } };
        }),
    removeMark: (id) =>
        set(({ draft, picked }) =>
            draft
                ? {
                      draft: { ...draft, holds: draft.holds.filter((hold) => hold.id !== id), loads: draft.loads.filter((load) => load.id !== id) },
                      picked: picked === id ? null : picked,
                  }
                : {},
        ),
    place: (at, normal) =>
        set(({ draft, placing }) => {

            if (!draft || !placing) return {};

            const { holds, loads } = draft;

            const on = [round(at)];

            const { id } = placing;

            // A moved mark is no longer what its label says, such as "Held by Deck".
            const move = <T extends Hold | Load>(mark: T): T => (mark.id === id ? { ...mark, on, label: undefined, ...('through' in mark && { through: undefined }) } : mark);

            if (id) return { draft: { ...draft, holds: holds.map(move), loads: loads.map(move) }, placing: null, picked: id };

            if (placing.type === 'hold') {

                const hold: Hold = { id: freeId('hold-', holds), on, kind: 'fixed' };

                return { draft: { ...draft, holds: [...holds, hold] }, placing: null, picked: hold.id };
            }

            const load: Load = { id: freeId('load-', loads), on, kind: 'force', force: round(normal, -PUSH) };

            return { draft: { ...draft, loads: [...loads, load] }, placing: null, picked: load.id };
        }),
    set: (view) => {

        set(view);

        if (!view.units) return;

        try {

            localStorage.setItem(UNITS, view.units);
        } catch {

            // The choice still holds until the page is closed.
        }
    },
}));

/** Whether the answer on screen no longer belongs to the setup beside it. */
export const isOutdated = ({ draft, run }: Pick<StressState, 'draft' | 'run'>) => Boolean(draft && run && (run.report.stale || !sameCalculation(draft, run.report)));
