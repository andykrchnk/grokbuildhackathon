import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

import { isoCBOR } from '@simplewebauthn/server/helpers';
import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';

import { createAuth } from './auth.ts';
import { createHttpHandler, type HttpOptions } from './http.ts';
import { createMemoryDb } from './memory-db.ts';
import { createChallenges, createPasskeys, PASSKEYS_COLLECTION } from './passkeys.ts';
import { createPlaces } from './places.ts';

const PASSWORD = 'correct horse battery';

const HOST = 'app.example.com';

const HOUR = 60 * 60 * 1000;

let hash = '';

beforeAll(async () => {

    hash = await Bun.password.hash(PASSWORD);
});

/** A software authenticator with one ES256 key, following the WebAuthn data formats. */
function createDevice() {

    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });

    const jwk = publicKey.export({ format: 'jwk' });

    const credentialId = randomBytes(16);

    const id = credentialId.toString('base64url');

    // Until it is registered here, the key belongs to some other site's user.
    let userHandle = 'c29tZW9uZQ';

    function clientData(type: string, challenge: string, origin: string) {

        return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
    }

    function authenticatorData(rpId: string, { counter, verified, attested }: { counter: number; verified: boolean; attested?: Buffer }) {

        const count = Buffer.alloc(4);

        count.writeUInt32BE(counter);

        const flags = 0x01 | (verified ? 0x04 : 0) | (attested ? 0x40 : 0);

        return Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
    }

    interface Ceremony {
        origin?: string;
        counter?: number;
        verified?: boolean;
    }

    return {
        id,
        create(options: any, { origin = 'https://' + HOST, counter = 0, verified = true }: Ceremony = {}) {

            userHandle = options.user.id;

            const key = isoCBOR.encode(
                new Map<number, number | Uint8Array>([
                    [1, 2],
                    [3, -7],
                    [-1, 1],
                    [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))],
                    [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))],
                ]) as any,
            );

            const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, credentialId.length]), credentialId, key]);

            const attestationObject = isoCBOR.encode(
                new Map<string, any>([
                    ['fmt', 'none'],
                    ['attStmt', new Map()],
                    ['authData', new Uint8Array(authenticatorData(options.rp.id, { counter, verified, attested }))],
                ]) as any,
            );

            return {
                id,
                rawId: id,
                type: 'public-key',
                clientExtensionResults: {},
                response: {
                    clientDataJSON: clientData('webauthn.create', options.challenge, origin).toString('base64url'),
                    attestationObject: Buffer.from(attestationObject).toString('base64url'),
                    transports: ['internal'],
                },
            };
        },
        get(options: any, { origin = 'https://' + HOST, counter = 0, verified = true }: Ceremony = {}) {

            const client = clientData('webauthn.get', options.challenge, origin);

            const data = authenticatorData(options.rpId, { counter, verified });

            const signature = createSign('sha256')
                .update(Buffer.concat([data, createHash('sha256').update(client).digest()]))
                .sign(privateKey);

            return {
                id,
                rawId: id,
                type: 'public-key',
                clientExtensionResults: {},
                response: {
                    clientDataJSON: client.toString('base64url'),
                    authenticatorData: data.toString('base64url'),
                    signature: signature.toString('base64url'),
                    userHandle,
                },
            };
        },
    };
}

/** A server over one in-memory database, and a browser that keeps its cookie. */
async function createSite({ users = ['ana', 'ben'], memory = createMemoryDb() }: { users?: string[]; memory?: ReturnType<typeof createMemoryDb> } = {}) {

    const auth = createAuth({ ALLOWED_USERS: users.map((name) => name + ':' + hash).join(';'), SESSION_SECRET: 's'.repeat(40) })!;

    const passkeys = createPasskeys({ auth, db: memory.db });

    const handle = await createHttpHandler({
        app: { fetch: () => new Response('app') },
        root: '/nowhere',
        sandbox: {} as HttpOptions['sandbox'],
        places: createPlaces(),
        auth,
        passkeys,
        production: true,
    });

    function browser({ host = HOST, address = '1.1.1.1' } = {}) {

        let cookie = '';

        async function send(path: string, body?: unknown, headers: Record<string, string> = {}) {

            const response = await handle(
                new Request('http://' + host + path, {
                    method: body === undefined ? 'GET' : 'POST',
                    headers: {
                        host,
                        cookie,
                        'x-real-ip': address,
                        ...(body === undefined ? {} : { 'content-type': 'application/json', origin: (host.startsWith('localhost') ? 'http://' : 'https://') + host }),
                        ...headers,
                    },
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                }),
                '10.0.0.1',
            );

            const set = response.headers.get('set-cookie');

            if (set) cookie = set.split(';')[0]!;

            return { status: response.status, headers: response.headers, body: (await response.json()) as any };
        }

        return {
            send,
            login: (username: string) => send('/auth/login', { username, password: PASSWORD }),
            async addPasskey(device: ReturnType<typeof createDevice>, ceremony?: Parameters<ReturnType<typeof createDevice>['create']>[1]) {

                const { body: options } = await send('/auth/passkeys/options', {});

                return send('/auth/passkeys', device.create(options, ceremony));
            },
            async usePasskey(device: ReturnType<typeof createDevice>, ceremony?: Parameters<ReturnType<typeof createDevice>['get']>[1]) {

                const { body: options } = await send('/auth/passkey/options', {});

                return send('/auth/passkey/login', device.get(options, ceremony));
            },
        };
    }

    return { memory, browser };
}

async function siteWithPasskey() {

    const site = await createSite();

    const device = createDevice();

    const ana = site.browser();

    await ana.login('ana');
    expect((await ana.addPasskey(device)).status).toBe(200);

    return { ...site, device, ana };
}

describe('challenges', () => {

    test('work once, for one purpose and one user', () => {

        const challenges = createChallenges();

        const issue = (purpose: 'sign-in' | 'add', username?: string) => Buffer.from(challenges.issue(purpose, username)).toString('base64url');

        const challenge = issue('add', 'ana');

        expect(challenges.redeem(challenge, 'sign-in')).toBe(false);
        expect(challenges.redeem(challenge, 'add', 'ben')).toBe(false);
        expect(challenges.redeem(challenge, 'add', 'ana')).toBe(true);
        expect(challenges.redeem(challenge, 'add', 'ana')).toBe(false);
        expect(challenges.redeem(issue('sign-in'), 'sign-in')).toBe(true);
        expect(issue('sign-in')).not.toBe(issue('sign-in'));
        expect(challenges.redeem('', 'sign-in')).toBe(false);
        expect(challenges.redeem(randomBytes(56).toString('base64url'), 'sign-in')).toBe(false);
        // Another process signs with another key.
        expect(createChallenges().redeem(issue('sign-in'), 'sign-in')).toBe(false);
    });

    test('the same bytes written differently count as the same challenge', () => {

        const challenges = createChallenges();

        const challenge = Buffer.from(challenges.issue('sign-in')).toString('base64url');

        expect(challenges.redeem(challenge, 'sign-in')).toBe(true);
        expect(challenges.redeem(challenge + '=', 'sign-in')).toBe(false);
    });

    test('expire after five minutes', () => {

        let time = 1_000_000;

        const challenges = createChallenges(() => time);

        const early = Buffer.from(challenges.issue('sign-in')).toString('base64url');

        const late = Buffer.from(challenges.issue('sign-in')).toString('base64url');

        time += 4 * 60 * 1000;
        expect(challenges.redeem(early, 'sign-in')).toBe(true);
        time += 2 * 60 * 1000;
        expect(challenges.redeem(late, 'sign-in')).toBe(false);
    });
});

describe('passkeys', () => {

    test('are added after a password and then sign in without a username', async () => {

        const { memory, browser, device, ana } = await siteWithPasskey();

        const listed = (await ana.send('/auth/passkeys')).body;

        expect(listed).toMatchObject({ limit: 10, passkeys: [{ name: 'Passkey' }] });
        expect(listed.passkeys[0].lastUsedAt).toBeUndefined();
        expect(Object.keys(listed.passkeys[0]).sort()).toEqual(['createdAt', 'id', 'name']);

        const fresh = browser();

        const { body: options, headers } = await fresh.send('/auth/passkey/options', {});

        expect(options).toMatchObject({ rpId: HOST, userVerification: 'required' });
        expect(options.allowCredentials).toBeUndefined();
        expect(headers.get('cache-control')).toBe('no-store');

        const signedIn = await fresh.send('/auth/passkey/login', device.get(options));

        expect(signedIn.status).toBe(200);
        expect(signedIn.body).toEqual({ username: 'ana', name: 'ana', role: 'admin' });
        expect(signedIn.headers.get('set-cookie')).toMatch(/^tendon_session=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800/);
        expect((await fresh.send('/auth/me')).body).toEqual({ username: 'ana', name: 'ana', role: 'admin' });
        expect((await fresh.send('/auth/passkeys')).body.passkeys[0].lastUsedAt).toBeString();

        // Only its own collection is written.
        expect([...memory.collections.keys()]).toEqual([PASSKEYS_COLLECTION]);
    });

    test('ask for a discoverable key with user verification and hide the username behind an ID', async () => {

        const { ana, device } = await siteWithPasskey();

        const { body: options } = await ana.send('/auth/passkeys/options', {});

        expect(options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
        expect(options.attestation).toBe('none');
        expect(options.excludeCredentials).toMatchObject([{ id: device.id }]);
        expect(Buffer.from(options.user.id, 'base64url').toString()).not.toContain('ana');
        expect(options.user.id).toBe((await ana.send('/auth/passkeys/options', {})).body.user.id);
    });

    test('refuse a replayed sign-in and a replayed registration', async () => {

        const { browser, device, ana } = await siteWithPasskey();

        const fresh = browser();

        const answer = device.get((await fresh.send('/auth/passkey/options', {})).body);

        expect((await fresh.send('/auth/passkey/login', answer)).status).toBe(200);
        expect((await browser().send('/auth/passkey/login', answer)).status).toBe(401);

        const second = createDevice();

        const created = second.create((await ana.send('/auth/passkeys/options', {})).body);

        expect((await ana.send('/auth/passkeys', created)).status).toBe(200);
        expect((await ana.send('/auth/passkeys', created)).status).toBe(400);
    });

    test('refuse a challenge of the other purpose or of another user', async () => {

        const { browser, device, ana } = await siteWithPasskey();

        // A sign-in challenge is open to everyone, so it must not add a key.
        const open = (await ana.send('/auth/passkey/options', {})).body;

        const template = (await ana.send('/auth/passkeys/options', {})).body;

        expect((await ana.send('/auth/passkeys', createDevice().create({ ...template, challenge: open.challenge }))).status).toBe(400);
        expect((await browser().send('/auth/passkey/login', device.get({ rpId: HOST, challenge: template.challenge }))).status).toBe(401);

        // A key made in Ana's session cannot be attached to Ben's account.
        const ben = browser();

        await ben.login('ben');

        const stolen = createDevice().create((await ana.send('/auth/passkeys/options', {})).body);

        expect((await ben.send('/auth/passkeys', stolen)).status).toBe(400);
        expect((await ben.send('/auth/passkeys')).body.passkeys).toEqual([]);
    });

    test('refuse another origin, another host and a missing user check', async () => {

        const { browser, device, ana } = await siteWithPasskey();

        expect((await browser().usePasskey(device, { origin: 'https://evil.example' })).status).toBe(401);
        expect((await browser().usePasskey(device, { origin: 'http://' + HOST })).status).toBe(401);
        expect((await browser().usePasskey(device, { verified: false })).status).toBe(401);
        expect((await ana.addPasskey(createDevice(), { origin: 'https://evil.example' })).status).toBe(400);
        expect((await ana.addPasskey(createDevice(), { verified: false })).status).toBe(400);

        // The same key presented under a host it was not made for.
        expect((await browser({ host: 'other.example.com' }).usePasskey(device, { origin: 'https://other.example.com' })).status).toBe(401);
        // Still fine where it belongs.
        expect((await browser().usePasskey(device)).status).toBe(200);
    });

    test('refuse a forged signature and an unknown key', async () => {

        const { browser, device } = await siteWithPasskey();

        const fresh = browser();

        const answer = device.get((await fresh.send('/auth/passkey/options', {})).body);

        const other = createDevice().get((await fresh.send('/auth/passkey/options', {})).body);

        expect((await fresh.send('/auth/passkey/login', { ...answer, response: { ...answer.response, signature: other.response.signature } })).status).toBe(401);

        const unknown = await fresh.usePasskey(createDevice());

        expect(unknown.status).toBe(401);
        expect(unknown.body.error).toContain('not known here');
        expect((await fresh.send('/auth/me')).status).toBe(401);
    });

    test('follow the signature counter', async () => {

        const { browser, device } = await siteWithPasskey();

        expect((await browser().usePasskey(device, { counter: 5 })).status).toBe(200);
        // A copy of the key that lags behind.
        expect((await browser().usePasskey(device, { counter: 5 })).status).toBe(401);
        expect((await browser().usePasskey(device, { counter: 0 })).status).toBe(401);
        expect((await browser().usePasskey(device, { counter: 6 })).status).toBe(200);
    });

    test('do not let a removed user in', async () => {

        const { memory, device } = await siteWithPasskey();

        const later = await createSite({ users: ['ben'], memory });

        const refused = await later.browser().usePasskey(device);

        expect(refused.status).toBe(401);
        expect(refused.body.error).toContain('not known here');
    });

    test('stop working once removed, and only their owner can remove them', async () => {

        const { browser, device, ana } = await siteWithPasskey();

        const { id } = (await ana.send('/auth/passkeys')).body.passkeys[0];

        const ben = browser();

        await ben.login('ben');
        expect((await ben.send('/auth/passkeys')).body.passkeys).toEqual([]);
        expect((await ben.send('/auth/passkeys/remove', { id })).status).toBe(404);
        expect((await browser().usePasskey(device)).status).toBe(200);

        expect((await ana.send('/auth/passkeys/remove', { id })).status).toBe(200);
        expect((await ana.send('/auth/passkeys/remove', { id })).status).toBe(404);
        expect((await browser().usePasskey(device)).status).toBe(401);
    });

    test('can be renamed by their owner only, and still sign in', async () => {

        const { browser, device, ana } = await siteWithPasskey();

        const { id } = (await ana.send('/auth/passkeys')).body.passkeys[0];

        const names = async () => (await ana.send('/auth/passkeys')).body.passkeys.map((passkey: { name: string }) => passkey.name);

        expect((await ana.send('/auth/passkeys/rename', { id, name: '  Môj  MacBook ' })).status).toBe(200);
        expect(await names()).toEqual(['Môj MacBook']);

        for (const name of ['', '   ', 'x'.repeat(41), 7]) expect((await ana.send('/auth/passkeys/rename', { id, name })).status).toBe(400);

        const ben = browser();

        expect((await ben.send('/auth/passkeys/rename', { id, name: 'Mine' })).status).toBe(401);
        await ben.login('ben');
        expect((await ben.send('/auth/passkeys/rename', { id, name: 'Mine' })).status).toBe(404);
        expect((await ana.send('/auth/passkeys/rename', { id, name: 'Evil' }, { origin: 'https://evil.example' })).status).toBe(403);
        expect(await names()).toEqual(['Môj MacBook']);
        expect((await browser().usePasskey(device)).status).toBe(200);
    });

    test('need a session, and a fresh password once the sign-in is older than ten minutes', async () => {

        const { browser } = await createSite();

        const ana = browser();

        for (const path of ['/auth/passkeys/options', '/auth/passkeys', '/auth/passkeys/remove']) expect((await ana.send(path, {})).status).toBe(401);

        expect((await ana.send('/auth/passkeys')).status).toBe(401);

        await ana.login('ana');

        try {

            setSystemTime(new Date(Date.now() + HOUR));

            const asked = await ana.send('/auth/passkeys/options', {});

            expect(asked.status).toBe(403);
            expect(asked.body.code).toBe('password_required');
            expect((await ana.send('/auth/passkeys/options', { password: 'wrong' })).body).toEqual({ error: 'Wrong password.' });

            const { status, body: options } = await ana.send('/auth/passkeys/options', { password: PASSWORD });

            expect(status).toBe(200);
            expect((await ana.send('/auth/passkeys', createDevice().create(options))).status).toBe(200);

            // Guessing here runs into the same limit as the sign-in form.
            for (let i = 0; i < 5; i++) await ana.send('/auth/passkeys/options', { password: 'wrong' });

            expect((await ana.send('/auth/passkeys/options', { password: PASSWORD })).status).toBe(429);
        } finally {

            setSystemTime();
        }
    });

    test('stop at ten per user, also when added at the same time', async () => {

        const { memory, ana } = await siteWithPasskey();

        for (let i = 0; i < 8; i++) expect((await ana.addPasskey(createDevice())).status).toBe(200);

        const open = await Promise.all([ana.send('/auth/passkeys/options', {}), ana.send('/auth/passkeys/options', {}), ana.send('/auth/passkeys/options', {})]);

        const added = await Promise.all(open.map(({ body }) => ana.send('/auth/passkeys', createDevice().create(body))));

        expect(added.filter(({ status }) => status === 200)).toHaveLength(1);
        expect(memory.collections.get(PASSKEYS_COLLECTION)!.docs).toHaveLength(10);
        expect((await ana.send('/auth/passkeys/options', {})).status).toBe(409);

        const names = (await ana.send('/auth/passkeys')).body.passkeys.map(({ name }: { name: string }) => name);

        expect(names).toHaveLength(10);
        expect(new Set(names).size).toBe(10);
    });

    test('share the attempt limit of an address with passwords', async () => {

        const { browser, device } = await siteWithPasskey();

        const attacker = browser({ address: '6.6.6.6' });

        for (let i = 0; i < 20; i++) expect((await attacker.usePasskey(createDevice())).status).toBe(401);

        expect((await attacker.usePasskey(device)).status).toBe(429);
        expect((await attacker.login('ana')).status).toBe(429);
        expect((await browser().usePasskey(device)).status).toBe(200);
    });

    test('work over http on localhost only, and not on a bare address', async () => {

        const { browser } = await createSite();

        const local = browser({ host: 'localhost:5175' });

        const device = createDevice();

        await local.login('ana');
        expect((await local.addPasskey(device, { origin: 'http://localhost:5175' })).status).toBe(200);
        expect((await local.usePasskey(device, { origin: 'http://localhost:5175' })).status).toBe(200);
        expect((await local.usePasskey(device, { origin: 'http://localhost:9999' })).status).toBe(401);
        expect((await browser({ host: '127.0.0.1:5175' }).send('/auth/passkey/options', {})).status).toBe(400);
    });

    test('refuse requests from other sites and oversized bodies', async () => {

        const { browser } = await siteWithPasskey();

        const fresh = browser();

        expect((await fresh.send('/auth/passkey/options', {}, { origin: 'https://evil.example' })).status).toBe(403);
        expect((await fresh.send('/auth/passkey/login', { pad: 'x'.repeat(20_000) })).status).toBe(413);
        expect((await fresh.send('/auth/passkey/login', { id: 'x' })).status).toBe(400);
        expect((await fresh.send('/auth/passkey/login', {}, { 'content-type': 'text/plain' })).status).toBe(415);
    });
});
