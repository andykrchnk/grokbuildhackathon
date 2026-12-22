import { create } from 'zustand';

// The member picked in the team panel. The viewport outlines its parts, also long after
// the run, so a reader can see who built what.

export interface Spotlight {
    /** The panel it was picked in: every reply of a conversation has its own team. */
    panel: string;
    name: string;
    position: number;
    parts: readonly string[];
}

export const useSpotlight = create<{ member: Spotlight | null }>(() => ({ member: null }));

/** Outlines a member's parts in the model; null takes the outline away. */
export function spotlight(member: Spotlight | null) {

    useSpotlight.setState({ member });
}
