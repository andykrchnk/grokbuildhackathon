import { create } from 'zustand';

import { readReturn, type Returned } from './callback.ts';

/** What somebody has to be told when the page opens, after a way through another page. */
interface Arrival extends Returned {
    /** They came back to finish deleting their account and nothing went wrong on the way. */
    confirmed: boolean;
    /** Their account was just deleted. */
    deleted: boolean;
}

const none: Arrival = { deleting: false, confirmed: false, deleted: false };

// Goes along to the next page of this tab only. In the address, any link could claim it.
const DELETED = 'axial.account.deleted';

function takeDeleted() {

    try {

        const deleted = sessionStorage.getItem(DELETED) !== null;

        sessionStorage.removeItem(DELETED);

        return deleted;
    } catch {

        return false;
    }
}

export function noteDeleted() {

    try {

        sessionStorage.setItem(DELETED, '1');
    } catch {

        // Without storage the sign-in screen opens without the sentence.
    }
}

/** Reads the arrival and clears the address, so a reload or a copied link does not tell it again. */
function arrive(): Arrival {

    if (typeof window === 'undefined') return none;

    const { pathname, search, hash } = window.location;

    const { returned, query } = readReturn(search);

    if (query !== search) window.history.replaceState(window.history.state, '', pathname + query + hash);

    return { ...returned, confirmed: returned.deleting && !returned.failure, deleted: takeDeleted() };
}

export const useArrival = create<Arrival>(arrive);

/** Everything was told, or the person went on. */
export function endArrival() {

    useArrival.setState({ ...none, failure: undefined });
}
