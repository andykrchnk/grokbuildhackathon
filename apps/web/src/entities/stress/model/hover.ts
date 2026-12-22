import { create } from 'zustand';

/** The mark under the pointer, in the viewer or in a list. The viewer lights up its faces. */
export const useStressHover = create<{ mark: string | null }>(() => ({ mark: null }));

export function hoverMark(mark: string | null) {

    if (useStressHover.getState().mark !== mark) useStressHover.setState({ mark });
}
