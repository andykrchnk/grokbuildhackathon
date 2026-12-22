// The one fetch every API request goes through, so cross-cutting request
// behavior has a single home. Same signature as fetch.

const unauthorized = new Set<() => void>();

/** Calls `listener` whenever the server refuses a request for lack of a session. */
export function onUnauthorized(listener: () => void) {

    unauthorized.add(listener);

    return () => {

        unauthorized.delete(listener);
    };
}

export async function apiFetch(input: string, init: RequestInit = {}) {

    const response = await fetch(input, { credentials: 'same-origin', ...init });

    if (response.status === 401 && !input.startsWith('/auth/')) unauthorized.forEach((listener) => listener());

    return response;
}
