import { create } from 'zustand';

// How the exchange between agents is shown, in every conversation: as notes to read or as a
// map of who writes to whom.

export type TeamView = 'notes' | 'map';

const key = 'axial.team.view';

function read(): TeamView {

    try {

        return localStorage.getItem(key) === 'map' ? 'map' : 'notes';
    } catch {

        return 'notes';
    }
}

export const useTeamView = create<{ view: TeamView }>(() => ({ view: typeof localStorage === 'undefined' ? 'notes' : read() }));

export function chooseTeamView(view: TeamView) {

    useTeamView.setState({ view });

    try {

        localStorage.setItem(key, view);
    } catch {

        // Private mode or a full quota: the choice still applies for this visit.
    }
}
