import { create } from 'zustand';

import type { Vector3 } from '@repo/types';
import type { Part } from '@/entities/assembly';

interface CameraCommand {
    target: Part | null;
    /** A spot on the part to look at from close by, in mm in the part's own frame. */
    at?: Vector3;
}

export const useCameraCommand = create<CameraCommand>(() => ({ target: null }));
export function focusCamera(target: Part | null, at?: Vector3) {

    useCameraCommand.setState({ target, at });
}
