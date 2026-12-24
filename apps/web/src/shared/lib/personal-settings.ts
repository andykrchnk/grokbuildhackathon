/**
 * Saved settings that say something about one person, under the app's existing `axial.*` prefix.
 * Signing out forgets them, so they do not mislead whoever comes next on the same browser. How the
 * app looks, such as the theme or where a window stands, belongs to the browser and stays.
 */
export const personalSettings = {
    model: 'axial.agent.model',
    team: 'axial.agent.team',
    agents: 'axial.agent.agents',
    suggestions: 'axial.agent.suggestions',
    voiceLanguage: 'axial.voice.language',
} as const;

/** Whether the app was open before without asking for an AI provider. Kept for each account, so signing in again does not ask again. */
export function openedKey(username: string | undefined) {

    return 'axial.connection.chosen' + (username ? '.' + username : '');
}

/** Whose settings these are: the username of the account that was signed in last. Other tabs are told when it changes. */
export const ownerKey = 'axial.account';

export function readOwner() {

    try {

        return localStorage.getItem(ownerKey) ?? undefined;
    } catch {

        return undefined;
    }
}

export function noteOwner(username: string) {

    try {

        localStorage.setItem(ownerKey, username);
    } catch {

        // Without storage no settings are kept either.
    }
}

/** `deleted`: an account that is gone for good, so nothing about it stays. */
export function forgetPersonalSettings({ deleted }: { deleted?: string } = {}) {

    try {

        for (const key of [...Object.values(personalSettings), ownerKey]) localStorage.removeItem(key);

        if (deleted) localStorage.removeItem(openedKey(deleted));
    } catch {

        // Without storage nothing was kept.
    }
}
