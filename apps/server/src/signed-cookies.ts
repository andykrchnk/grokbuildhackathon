import { createHmac, timingSafeEqual } from 'node:crypto';

// Cookies that carry their own content and prove that this server wrote it.

/** The value of a cookie the browser sent. */
export function readCookie(request: Request, name: string) {

    return (request.headers.get('cookie') ?? '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(name + '='))
        ?.slice(name.length + 1);
}

/**
 * `purpose` goes into the signature, so a cookie made for one thing never passes for another. The line
 * break keeps it apart from the content, which cannot contain one.
 */
export function createSigner(secret: string) {

    function sign(text: string) {

        return createHmac('sha256', secret).update(text).digest('base64url');
    }

    const signatureOf = (payload: string, purpose: string | undefined) => sign(purpose === undefined ? payload : purpose + '\n' + payload);

    return {
        sign,
        seal(content: object, purpose?: string) {

            const payload = Buffer.from(JSON.stringify(content)).toString('base64url');

            return payload + '.' + signatureOf(payload, purpose);
        },
        /** What was sealed for this purpose, or undefined for anything else. */
        open(value: string, purpose?: string): { content: unknown; signature: string } | undefined {

            const [payload, signature] = value.split('.');

            if (!payload || !signature) return undefined;

            const expected = Buffer.from(signatureOf(payload, purpose));

            const actual = Buffer.from(signature);

            if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;

            try {

                return { content: JSON.parse(Buffer.from(payload, 'base64url').toString()), signature };
            } catch {

                return undefined;
            }
        },
    };
}

export type Signer = ReturnType<typeof createSigner>;
