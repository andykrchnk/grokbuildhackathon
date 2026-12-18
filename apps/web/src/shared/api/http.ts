// The one fetch every API request goes through, so cross-cutting request
// behavior has a single home. Same signature as fetch.

export function apiFetch(input: string, init: RequestInit = {}) {

    return fetch(input, init);
}
