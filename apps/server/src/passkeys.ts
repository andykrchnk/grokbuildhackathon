import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers';
import { z } from 'zod';

import { PasswordZod, RECENT_MS, TOO_MANY_ATTEMPTS, type Auth } from './auth.ts';
import { passkeySite, readJson } from './request.ts';

import type { Collection, Db } from 'mongodb';

// Passkeys: sign in with the device instead of a password. @simplewebauthn/server checks
// every signature; this file owns the challenges, the stored keys and who may add one.

export interface PasskeyDocument {
    id: string;
    /** The authenticator's own ID for the key, base64url. */
    credentialId: string;
    username: string;
    /** 0 to MAX_PASSKEYS - 1. Unique per user, so parallel requests cannot pass the limit. */
    slot: number;
    /** The ID the authenticator was given for the user; see `userHandle` in auth.ts. */
    userHandle: string;
    /** The host the key was made for. */
    rpId: string;
    /** COSE public key, base64url. */
    publicKey: string;
    counter: number;
    transports: string[];
    name: string;
    createdAt: Date;
    lastUsedAt?: Date;
}

export const PASSKEYS_COLLECTION = 'auth_passkeys';

export const MAX_PASSKEYS = 10;

const CHALLENGE_MS = 5 * 60 * 1000;

const MAX_BODY_BYTES = 16 * 1024;

// ES256 and RS256: between them every authenticator offers one, and every runtime checks both.
const ALGORITHMS = [-7, -257];

const Base64UrlZod = z
    .string()
    .min(1)
    .max(8192)
    .regex(/^[A-Za-z0-9_-]+$/);

const CredentialZod = z.object({ id: Base64UrlZod, rawId: Base64UrlZod, type: z.literal('public-key') });

const SignInZod = CredentialZod.extend({
    response: z.object({ clientDataJSON: Base64UrlZod, authenticatorData: Base64UrlZod, signature: Base64UrlZod, userHandle: Base64UrlZod }),
});

const AddZod = CredentialZod.extend({
    response: z.object({ clientDataJSON: Base64UrlZod, attestationObject: Base64UrlZod, transports: z.array(z.string().max(20)).max(10).default([]) }),
});

const ConfirmZod = z.object({ password: PasswordZod.optional() });

const RemoveZod = z.object({ id: z.uuid() });

const NAME_MAX = 40;

const RenameZod = RemoveZod.extend({
    name: z
        .string()
        .max(200)
        .transform((name) => name.trim().replace(/\s+/g, ' ').toWellFormed())
        .pipe(z.string().min(1).max(NAME_MAX)),
});

// Where a key is kept, for a readable name in the list. IDs from
// https://github.com/passkeydeveloper/passkey-authenticator-aaguids
const PROVIDERS: Record<string, string> = {
    'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'Apple Passwords',
    'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'Apple Passwords',
    'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
    'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
    '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
    '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
    '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
    '771b48fd-d3d4-4f74-9232-fc157ab0507a': 'Edge on Mac',
    'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
    'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
    '531126d6-e717-415c-9320-3d9aa6981239': 'Dashlane',
    '53414d53-554e-4700-0000-000000000000': 'Samsung Pass',
    '50726f74-6f6e-5061-7373-50726f746f6e': 'Proton Pass',
};

function nameFor(aaguid: string, transports: string[], taken: string[]) {

    const base = PROVIDERS[aaguid] ?? (transports.includes('usb') || transports.includes('nfc') ? 'Security key' : 'Passkey');

    let name = base;

    for (let n = 2; taken.includes(name); n++) name = base + ' ' + n;

    return name;
}

type Purpose = 'sign-in' | 'add';

/**
 * Random challenges that work once, for one purpose and one user, for five minutes. They
 * carry their own expiry and a signature, so asking for many of them takes no memory and
 * cannot push out someone else's. The key lives as long as the process: a restart ends
 * every open challenge.
 */
export function createChallenges(now = Date.now) {

    const key = randomBytes(32);

    const used = new Map<string, number>();

    const BODY = 24;

    function mac(body: Buffer, purpose: Purpose, username: string) {

        return createHmac('sha256', key)
            .update(purpose + '\n' + username + '\n')
            .update(body)
            .digest();
    }

    return {
        issue(purpose: Purpose, username = '') {

            const body = randomBytes(BODY);

            body.writeBigUInt64BE(BigInt(now() + CHALLENGE_MS), BODY - 8);

            return new Uint8Array(Buffer.concat([body, mac(body, purpose, username)]));
        },
        /** True once for a challenge that was issued for exactly this purpose and user. */
        redeem(challenge: string, purpose: Purpose, username = '') {

            for (const [id, expiresAt] of used) if (expiresAt < now()) used.delete(id);

            const raw = Buffer.from(challenge, 'base64url');

            if (raw.length !== BODY + 32) return false;

            const body = raw.subarray(0, BODY);

            if (!timingSafeEqual(raw.subarray(BODY), mac(body, purpose, username))) return false;

            const expiresAt = Number(body.readBigUInt64BE(BODY - 8));

            const id = raw.toString('hex');

            if (expiresAt < now() || used.has(id)) return false;

            used.set(id, expiresAt);

            return true;
        },
    };
}

function challengeOf(clientDataJSON: string) {

    try {

        const { challenge } = decodeClientDataJSON(clientDataJSON);

        return typeof challenge === 'string' ? challenge : '';
    } catch {

        return '';
    }
}

function isDuplicateKey(error: unknown) {

    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

function refuse(status: number, error: string, code?: string) {

    return Response.json({ error, ...(code ? { code } : {}) }, { status });
}

const NOT_SIGNED_IN = 'Not signed in';

const WRONG_HOST = 'Passkeys do not work on this address.';

const EXPIRED = 'That took too long. Try again.';

const UNKNOWN = 'This passkey is not known here. Choose another way to sign in.';

const NO_PASSWORD = 'Passkeys are for accounts with a password.';

const NOT_ADDED = 'The passkey could not be added. Try again.';

const FAILED = 'The passkey could not be checked. Try again or use your password.';

const FULL = `You already have ${MAX_PASSKEYS} passkeys. Remove one to add another.`;

export type Passkeys = ReturnType<typeof createPasskeys>;

export function createPasskeys({ auth, db, rpName = 'TendonAI' }: { auth: Auth; db: Db; rpName?: string }) {

    const challenges = createChallenges();

    let ready: Promise<Collection<PasskeyDocument>> | undefined;

    function collection() {

        if (!ready) {

            const passkeys = db.collection<PasskeyDocument>(PASSKEYS_COLLECTION);

            ready = Promise.all([
                passkeys.createIndex({ id: 1 }, { unique: true }),
                passkeys.createIndex({ credentialId: 1 }, { unique: true }),
                passkeys.createIndex({ username: 1, slot: 1 }, { unique: true }),
            ]).then(() => passkeys);
            ready.catch(() => (ready = undefined));
        }

        return ready;
    }

    async function listFor(username: string) {

        return (await collection()).find({ username }).sort({ createdAt: 1 }).toArray();
    }

    function publicView({ id, name, createdAt, lastUsedAt }: PasskeyDocument) {

        return { id, name, createdAt: createdAt.toISOString(), ...(lastUsedAt ? { lastUsedAt: lastUsedAt.toISOString() } : {}) };
    }

    /** Whose passkeys a request is about. An account from Google or GitHub has no password that could protect adding one. */
    function ownerOf(request: Request) {

        const session = auth.readSession(request);

        if (!session) return { refused: refuse(401, NOT_SIGNED_IN) };

        return auth.isAllowed(session.username) ? session : { refused: refuse(403, NO_PASSWORD) };
    }

    async function signInOptions(request: Request) {

        const site = passkeySite(request);

        if (!site) return refuse(400, WRONG_HOST);

        // No list of allowed keys: the device offers what it has, so no username is needed.
        return Response.json(await generateAuthenticationOptions({ rpID: site.rpId, challenge: challenges.issue('sign-in'), userVerification: 'required', timeout: CHALLENGE_MS }));
    }

    async function signIn(request: Request) {

        const site = passkeySite(request);

        if (!site) return refuse(400, WRONG_HOST);

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = SignInZod.safeParse(json.body);

        if (!parsed.success) return refuse(400, FAILED);

        const attempt = auth.startAttempt(request);

        if (!attempt) return refuse(429, TOO_MANY_ATTEMPTS);

        const response = parsed.data;

        const challenge = challengeOf(response.response.clientDataJSON);

        // Spent before anything else is looked at, so a failed answer cannot be retried.
        if (!challenges.redeem(challenge, 'sign-in')) return refuse(401, EXPIRED);

        const passkeys = await collection();

        const stored = await passkeys.findOne({ credentialId: response.id });

        // A user taken off ALLOWED_USERS keeps nothing, passkeys included.
        if (!stored || !auth.isAllowed(stored.username) || stored.rpId !== site.rpId || stored.userHandle !== response.response.userHandle) return refuse(401, UNKNOWN);

        const result = await verifyAuthenticationResponse({
            response: { ...response, clientExtensionResults: {} },
            expectedChallenge: challenge,
            expectedOrigin: site.origin,
            expectedRPID: site.rpId,
            requireUserVerification: true,
            // The library refuses a counter that did not move on, the sign of a copied key.
            credential: { id: stored.credentialId, publicKey: new Uint8Array(Buffer.from(stored.publicKey, 'base64url')), counter: stored.counter, transports: stored.transports },
        }).catch(() => undefined);

        if (!result?.verified) return refuse(401, FAILED);

        // Matching the old counter too means a key removed or used elsewhere meanwhile does not get in.
        const saved = await passkeys.updateOne({ id: stored.id, counter: stored.counter }, { $set: { counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() } });

        if (!saved.matchedCount) return refuse(401, FAILED);

        attempt.succeed();

        return auth.startSession(stored.username);
    }

    async function list(request: Request) {

        const session = ownerOf(request);

        if ('refused' in session) return session.refused;

        return Response.json({ passkeys: (await listFor(session.username)).map(publicView), limit: MAX_PASSKEYS });
    }

    async function addOptions(request: Request) {

        const session = ownerOf(request);

        if ('refused' in session) return session.refused;

        const site = passkeySite(request);

        if (!site) return refuse(400, WRONG_HOST);

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = ConfirmZod.safeParse(json.body);

        if (!parsed.success) return refuse(400, 'Enter your password.');

        // An open session alone is not enough: whoever finds the browser unlocked could
        // otherwise leave their own key behind.
        if (Date.now() - session.signedInAt > RECENT_MS) {

            if (!parsed.data.password) return refuse(403, 'Enter your password to add a passkey.', 'password_required');

            const checked = await auth.checkPassword(request, session.username, parsed.data.password);

            if ('error' in checked) return refuse(checked.status, checked.status === 401 ? 'Wrong password.' : checked.error);
        }

        const existing = await listFor(session.username);

        if (existing.length >= MAX_PASSKEYS) return refuse(409, FULL);

        return Response.json(
            await generateRegistrationOptions({
                rpName,
                rpID: site.rpId,
                userName: session.username,
                userDisplayName: session.username,
                userID: new Uint8Array(Buffer.from(auth.userHandle(session.username), 'base64url')),
                challenge: challenges.issue('add', session.username),
                timeout: CHALLENGE_MS,
                attestationType: 'none',
                excludeCredentials: existing.map(({ credentialId, transports }) => ({ id: credentialId, transports })),
                authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
                supportedAlgorithmIDs: ALGORITHMS,
            }),
        );
    }

    async function add(request: Request) {

        const session = ownerOf(request);

        if ('refused' in session) return session.refused;

        const site = passkeySite(request);

        if (!site) return refuse(400, WRONG_HOST);

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = AddZod.safeParse(json.body);

        if (!parsed.success) return refuse(400, NOT_ADDED);

        const response = parsed.data;

        const challenge = challengeOf(response.response.clientDataJSON);

        // Only addOptions hands these out, after the password check and for this user alone.
        if (!challenges.redeem(challenge, 'add', session.username)) return refuse(400, EXPIRED);

        const result = await verifyRegistrationResponse({
            response: { ...response, clientExtensionResults: {} },
            expectedChallenge: challenge,
            expectedOrigin: site.origin,
            expectedRPID: site.rpId,
            requireUserVerification: true,
            supportedAlgorithmIDs: ALGORITHMS,
        }).catch(() => undefined);

        if (!result?.verified) return refuse(400, NOT_ADDED);

        const passkeys = await collection();

        const existing = await listFor(session.username);

        const slot = Array.from({ length: MAX_PASSKEYS }, (_, index) => index).find((index) => !existing.some((passkey) => passkey.slot === index));

        if (slot === undefined) return refuse(409, FULL);

        const { credential, aaguid } = result.registrationInfo;

        const { transports } = response.response;

        const document: PasskeyDocument = {
            id: crypto.randomUUID(),
            credentialId: credential.id,
            username: session.username,
            slot,
            userHandle: auth.userHandle(session.username),
            rpId: site.rpId,
            publicKey: Buffer.from(credential.publicKey).toString('base64url'),
            counter: credential.counter,
            transports,
            name: nameFor(
                aaguid,
                transports,
                existing.map((passkey) => passkey.name),
            ),
            createdAt: new Date(),
        };

        try {

            await passkeys.insertOne({ ...document });
        } catch (error) {

            if (!isDuplicateKey(error)) throw error;

            // The same key again, or another tab took the slot first.
            return refuse(409, NOT_ADDED);
        }

        return Response.json({ passkey: publicView(document) });
    }

    async function rename(request: Request) {

        const session = ownerOf(request);

        if ('refused' in session) return session.refused;

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = RenameZod.safeParse(json.body);

        if (!parsed.success) return refuse(400, `Use a name of 1 to ${NAME_MAX} characters.`);

        const { id, name } = parsed.data;

        const { matchedCount } = await (await collection()).updateOne({ id, username: session.username }, { $set: { name } });

        return matchedCount ? Response.json({ ok: true }) : refuse(404, 'This passkey was already removed.');
    }

    async function remove(request: Request) {

        const session = ownerOf(request);

        if ('refused' in session) return session.refused;

        const json = await readJson(request, MAX_BODY_BYTES);

        if ('refused' in json) return json.refused;

        const parsed = RemoveZod.safeParse(json.body);

        const result = parsed.success && (await (await collection()).deleteOne({ id: parsed.data.id, username: session.username }));

        return result && result.deletedCount ? Response.json({ ok: true }) : refuse(404, 'This passkey was already removed.');
    }

    return { signInOptions, signIn, list, addOptions, add, rename, remove };
}
