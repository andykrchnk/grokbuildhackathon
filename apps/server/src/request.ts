import { isIP } from 'node:net';

// What the server needs to know about a request before it answers.

/** How long the body of a request may take to arrive. */
const BODY_MS = 30_000;

// Railway's edge sets X-Real-IP and appends the caller to X-Forwarded-For, so only the
// last entry is trustworthy; the first is whatever the client sent.
export function clientAddress(request: Request) {

    const address = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',').at(-1) ?? 'unknown';

    return address.trim().slice(0, 64) || 'unknown';
}

/** Lets only so many in at the same time: of one guest, and of all together. */
export function createGate({ each, all }: { each: number; all: number }) {

    const inside = new Map<string, number>();

    let total = 0;

    /** Undefined when it is full. Otherwise call what it returns once, on the way out. */
    return function enter(guest: string): (() => void) | undefined {

        const own = inside.get(guest) ?? 0;

        if (own >= each || total >= all) return undefined;
        inside.set(guest, own + 1);
        total++;

        return () => {

            const left = (inside.get(guest) ?? 1) - 1;

            if (left) inside.set(guest, left);
            else inside.delete(guest);
            total--;
        };
    };
}

/** Refuses a request whose body is not read to the end, so the connection cannot be used again. */
const refuseBody = (error: string, status: number) => ({ refused: Response.json({ error }, { status, headers: { connection: 'close' } }) });

/**
 * Reads the whole body of a request. One that comes in pieces does not say how long it is, and Bun lets it grow
 * without a limit. One that breaks off half way never ends by itself. So this counts, and stops when the request
 * is aborted or takes too long.
 */
export async function readBody(
    request: Request,
    { limit, patienceMs = BODY_MS }: { limit: number; patienceMs?: number },
): Promise<{ body: Uint8Array<ArrayBuffer> } | { refused: Response }> {

    if (!request.body) return { body: new Uint8Array() };

    const reader = request.body.getReader();

    const whole = new Bun.ArrayBufferSink();

    let size = 0;

    let isCutOff = false;

    // Also ends the read that is waiting.
    function cutOff() {

        isCutOff = true;
        void reader.cancel().catch(() => undefined);
    }

    const timer = setTimeout(cutOff, patienceMs);

    request.signal.addEventListener('abort', cutOff, { once: true });

    if (request.signal.aborted) cutOff();

    try {

        for (;;) {

            const piece = await reader.read().catch(cutOff);

            if (isCutOff || !piece) return refuseBody('The request did not arrive completely. Try again.', 408);

            if (piece.done) return { body: new Uint8Array(whole.end() as ArrayBuffer) };

            size += piece.value.byteLength;

            if (size > limit) {

                cutOff();

                return refuseBody('Request too large', 413);
            }

            whole.write(piece.value);
        }
    } finally {

        clearTimeout(timer);
        request.signal.removeEventListener('abort', cutOff);
    }
}

/** Reads a small JSON body. Other content types are refused, because forms on other sites can send them. */
export async function readJson(request: Request, limit: number): Promise<{ body: unknown } | { refused: Response }> {

    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
        return { refused: Response.json({ error: 'Unsupported request' }, { status: 415 }) };

    const sent = await readBody(request, { limit });

    if ('refused' in sent) return sent;

    try {

        return { body: JSON.parse(new TextDecoder().decode(sent.body)) };
    } catch {

        return { body: undefined };
    }
}

/** The host name and port the browser asked for; undefined when the Host header is missing or malformed. */
function requestHost(request: Request) {

    const host = request.headers.get('host')?.toLowerCase();

    if (!host) return undefined;

    try {

        const url = new URL('http://' + host);

        // Anything the parser had to rewrite (a user name, a path, 0x7f.1) is not a plain host.
        return url.host === host ? { host, hostname: url.hostname } : undefined;
    } catch {

        return undefined;
    }
}

export function isLoopbackAddress(address: string) {

    const plain = address
        .trim()
        .toLowerCase()
        .replace(/^::ffff:/, '');

    return plain === '::1' || (isIP(plain) === 4 && plain.startsWith('127.'));
}

/**
 * True only when the caller sits on this computer: the connection, every proxy hop that
 * was reported, and the host name the browser used. The host check also stops a foreign
 * domain that was pointed at 127.0.0.1.
 */
export function isLoopbackRequest(request: Request, peer: string | undefined) {

    const hostname = requestHost(request)?.hostname;

    if (!peer || !isLoopbackAddress(peer)) return false;

    if (hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '[::1]') return false;

    const hops = [request.headers.get('x-real-ip'), request.headers.get('x-forwarded-for')].filter((value) => value !== null).flatMap((value) => value.split(','));

    return !request.headers.has('forwarded') && hops.every(isLoopbackAddress);
}

/**
 * The site a passkey belongs to, from the host the browser asked for. TLS ends before this
 * server, so every host counts as https except localhost. Passkeys do not work on plain IP
 * addresses.
 */
export function passkeySite(request: Request) {

    const url = requestHost(request);

    if (!url || isIP(url.hostname.replace(/^\[|\]$/g, ''))) return undefined;

    return { rpId: url.hostname, origin: (url.hostname === 'localhost' ? 'http://' : 'https://') + url.host };
}
