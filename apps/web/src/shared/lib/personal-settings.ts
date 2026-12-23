/**
 * Saved settings that say something about one person, under the app's existing `axial.*` prefix.
 * Signing out forgets them, so they do not mislead whoever comes next on the same browser. How the
 * app looks, such as the theme or where a window stands, belongs to the browser and stays.
 */
export const personalSettings = {
    model: 'axial.agent.model',
    team: 'axial.agent.team',
    suggestions: 'axial.agent.suggestions',
    voiceLanguage: 'axial.voice.language',
} as const;

/** Whether the app was open before without asking for an AI provider. Kept for each account, so signing in again does not ask again. */
export function openedKey(username: string | undefined) {

    return 'axial.connection.chosen' + (username ? '.' + username : '');
}

/** `deleted`: an account that is gone for good, so nothing about it stays. */
export function forgetPersonalSettings({ deleted }: { deleted?: string } = {}) {

    try {

        for (const key of Object.values(personalSettings)) localStorage.removeItem(key);

        if (deleted) localStorage.removeItem(openedKey(deleted));
    } catch {

        // Without storage nothing was kept.
    }
}
