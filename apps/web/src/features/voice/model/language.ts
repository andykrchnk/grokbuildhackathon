import { create } from 'zustand';

import { personalSettings } from '@/shared/lib/personal-settings';

// Browsers cannot tell which language someone speaks, so it is a setting. It starts with the
// browser's own language.

const key = personalSettings.voiceLanguage;

export const voiceLanguages = [
    ['en-US', 'English'],
    ['sk-SK', 'Slovenčina'],
    ['cs-CZ', 'Čeština'],
    ['de-DE', 'Deutsch'],
    ['es-ES', 'Español'],
    ['fr-FR', 'Français'],
    ['it-IT', 'Italiano'],
    ['hu-HU', 'Magyar'],
    ['pl-PL', 'Polski'],
    ['pt-BR', 'Português'],
    ['uk-UA', 'Українська'],
] as const;

const tags = voiceLanguages.map(([tag]) => tag as string);

function initial() {

    if (typeof navigator === 'undefined') return 'en-US';

    try {

        const saved = localStorage.getItem(key);

        if (saved && tags.includes(saved)) return saved;
    } catch {

        // Storage can be off; the browser's language still applies.
    }

    for (const wanted of navigator.languages) {

        const found = tags.find((tag) => tag.split('-')[0] === wanted.split('-')[0]);

        if (found) return found;
    }

    return 'en-US';
}

export const useVoiceLanguage = create<{ language: string }>(() => ({ language: initial() }));

export function chooseVoiceLanguage(language: string) {

    useVoiceLanguage.setState({ language });

    try {

        localStorage.setItem(key, language);
    } catch {

        // The choice still applies for this visit.
    }
}
