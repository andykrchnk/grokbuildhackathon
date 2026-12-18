import { create } from 'zustand';

import type { Part } from '@/entities/assembly';

export const useCameraCommand = create<{ target: Part | null }>(() => ({ target: null }));
export function focusCamera(target: Part | null) {

    useCameraCommand.setState({ target });
}
