import { isIP } from 'node:net';

// What the sign-in code needs to know about a request.

// Railway's edge sets X-Real-IP and appends the caller to X-Forwarded-For, so only the
// last entry is trustworthy; the first is whatever the client sent.
export function clientAddress(request: Request) {

    const address = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',').at(-1) ?? 'unknown';

    return address.trim().slice(0, 64) || 'unknown';
}

/** Reads a small JSON body. Other content types are refused, because forms on other sites can send them. */
export async function readJson(request: Request, limit: number): Promise<{ body: unknown } | { refused: Response }> {

    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
        return { refused: Response.json({ error: 'Unsupported request' }, { status: 415 }) };

    const text = await request.text().catch(() => '');

    if (text.length > limit) return { refused: Response.json({ error: 'Request too large' }, { status: 413 }) };

    try {

        return { body: JSON.parse(text) };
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
