import { create } from 'zustand';

/** How strongly the canvas answers the pointer, wheel and trackpad, 1 = default. */
export type CameraSensitivity = { orbit: number; zoom: number; pan: number };

export const sensitivityRange = { min: 0.25, max: 2, step: 0.05 } as const;

export const defaultSensitivity: CameraSensitivity = { orbit: 1, zoom: 1, pan: 1 };

// Kept under the app's existing `axial.*` prefix so saved state survives.
const key = 'axial.camera.sensitivity';

function clamp(value: unknown) {

    const number = typeof value === 'number' && Number.isFinite(value) ? value : 1;

    return Math.min(sensitivityRange.max, Math.max(sensitivityRange.min, number));
}

function read(): CameraSensitivity {

    try {

        const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<CameraSensitivity> | null;

        if (!saved) return defaultSensitivity;

        return { orbit: clamp(saved.orbit), zoom: clamp(saved.zoom), pan: clamp(saved.pan) };
    } catch {

        return defaultSensitivity;
    }
}

export const useCameraSensitivity = create<CameraSensitivity>(() => (typeof localStorage === 'undefined' ? defaultSensitivity : read()));

export function setCameraSensitivity(change: Partial<CameraSensitivity> | null) {

    const next = change ? { ...useCameraSensitivity.getState(), ...change } : defaultSensitivity;

    const clean = { orbit: clamp(next.orbit), zoom: clamp(next.zoom), pan: clamp(next.pan) };

    useCameraSensitivity.setState(clean);

    try {

        localStorage.setItem(key, JSON.stringify(clean));
    } catch {

        // Private mode or a full quota: the setting still applies for this visit.
    }
}
