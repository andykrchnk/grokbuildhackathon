// The server's challenge lasts five minutes, so an offer that waits longer gets a new one.
export const RENEW_OFFER_MS = 4 * 60 * 1000;

/** What an offer needs to know about the page it is made on. */
export interface OfferPage {
    hasFocus(): boolean;
    addEventListener(type: 'focus', listener: () => void): void;
    removeEventListener(type: 'focus', listener: () => void): void;
}

const browserPage: OfferPage = {
    // Not `visibilityState`: a page in a covered window or a closed side panel can count as visible.
    hasFocus: () => document.hasFocus(),
    addEventListener: (type, listener) => window.addEventListener(type, listener),
    removeEventListener: (type, listener) => window.removeEventListener(type, listener),
};

/**
 * Makes an offer and renews it before its challenge runs out, but only while someone uses
 * the page, and never again once they refused one. An offer is meant to be silent, yet some
 * browsers inside other apps say they support that and open the fingerprint dialog instead.
 * A forgotten tab would then ask for a finger every few minutes. `refused` outlives a
 * pause of the offers. Returns a function that ends them.
 */
export function keepOffering(offer: () => Promise<void>, refused: { current: boolean }, page = browserPage) {

    let due = true;

    let timer: ReturnType<typeof setTimeout> | undefined;

    function renew() {

        if (!due || refused.current || !page.hasFocus()) return;

        due = false;
        timer = setTimeout(() => {

            due = true;
            renew();
        }, RENEW_OFFER_MS);

        offer().catch((error: unknown) => {

            // An offer that failed or gave way to another request may be made again.
            if (error instanceof Error && error.name === 'NotAllowedError') refused.current = true;
        });
    }

    renew();
    page.addEventListener('focus', renew);

    return () => {

        clearTimeout(timer);
        page.removeEventListener('focus', renew);
    };
}
